import { describe, expect, it } from "vitest";
import { FakeLLMProvider } from "../fakes";
import { ParseError, parseDocument, type ParseInput } from "../../src/services/parser";

const imageInput: ParseInput = {
  bytes: new Uint8Array([1, 2, 3]).buffer,
  mimeType: "image/jpeg",
};

const pdfInput: ParseInput = {
  bytes: new Uint8Array([4, 5, 6]).buffer,
  mimeType: "application/pdf",
};

describe("parseDocument", () => {
  it("图片先 vision 转录，再 text-only 结构化", async () => {
    const fake = new FakeLLMProvider();
    fake.visionResults.push(
      JSON.stringify({
        doc_type: "lab_report",
        doc_date: "2026-03-14",
        content_md: "# 检验报告\n空腹血糖 8.9",
      })
    );
    fake.chatResults.push(
      JSON.stringify({
        payload: { items: [{ name: "空腹血糖", value: 8.9 }] },
        facts: [
          {
            category: "lab",
            name: "空腹血糖",
            value_num: 8.9,
            fact_date: "2026-03-14",
            source_quote: "空腹血糖 8.9",
          },
        ],
      })
    );

    const result = await parseDocument(fake, imageInput);

    expect(result.status).toBe("done");
    expect(result.doc_type).toBe("lab_report");
    expect(result.payload).toEqual({ items: [{ name: "空腹血糖", value: 8.9 }] });
    expect(result.facts).toHaveLength(1);
    expect(result.facts[0]).toMatchObject({
      name_norm: "glucose_fasting",
      fact_date: "2026-03-14",
      char_start: "# 检验报告\n空腹血糖 8.9".indexOf("空腹血糖 8.9"),
      char_end: "# 检验报告\n空腹血糖 8.9".length,
    });
    expect(fake.visionCalls).toHaveLength(1);
    expect(fake.chatCalls).toHaveLength(1);
    expect(fake.visionCalls[0].mimeType).toBe("image/jpeg");
    expect(fake.visionCalls[0].prompt).toContain("忠实转录");
    expect(fake.chatCalls[0].options).toMatchObject({ responseFormat: "json_object", temperature: 0 });
  });

  it("text PDF 不调用 vision", async () => {
    const fake = new FakeLLMProvider();
    fake.chatResults.push(
      JSON.stringify({ doc_type: "lab_report", content_md: "# PDF 转录", doc_date: null }),
      JSON.stringify({ payload: {}, facts: [] })
    );

    const result = await parseDocument(fake, { ...pdfInput, extractedPdfText: "# 已抽取文本" });

    expect(result.status).toBe("done");
    expect(result.content_md).toBe("# PDF 转录");
    expect(fake.visionCalls).toHaveLength(0);
    expect(fake.chatCalls).toHaveLength(2);
    expect(fake.chatCalls[0].messages.map((message) => message.content).join("\n")).toContain("# 已抽取文本");
  });

  it("结构化两次校验失败时 partial，全文仍返回", async () => {
    const fake = new FakeLLMProvider();
    fake.visionResults.push(JSON.stringify({ doc_type: "other", content_md: "# 忠实全文" }));
    fake.chatResults.push("not json", "still invalid");

    const result = await parseDocument(fake, imageInput);

    expect(result.status).toBe("partial");
    expect(result.content_md).toBe("# 忠实全文");
    expect(result.payload).toEqual({});
    expect(result.facts).toEqual([]);
    expect(result.structure_error).toBeTruthy();
    expect(fake.chatCalls).toHaveLength(2);
  });

  it("扫描 PDF 抛稳定错误码", async () => {
    const fake = new FakeLLMProvider();

    await expect(parseDocument(fake, { ...pdfInput, extractedPdfText: null })).rejects.toMatchObject({
      code: "SCANNED_PDF_UNSUPPORTED",
    });
    expect(fake.chatCalls).toHaveLength(0);
    expect(fake.visionCalls).toHaveLength(0);
  });

  it("转录 JSON 首次失败后最多重试一次，成功后继续结构化", async () => {
    const fake = new FakeLLMProvider();
    fake.visionResults.push(
      "not json",
      JSON.stringify({ doc_type: "other", content_md: "# 第二次转录" })
    );
    fake.chatResults.push(JSON.stringify({ payload: {}, facts: [] }));

    const result = await parseDocument(fake, imageInput);

    expect(result.status).toBe("done");
    expect(result.content_md).toBe("# 第二次转录");
    expect(fake.visionCalls).toHaveLength(2);
  });

  it("转录两次失败抛 TRANSCRIPTION_FAILED", async () => {
    const fake = new FakeLLMProvider();
    fake.visionResults.push("not json", "still invalid");

    await expect(parseDocument(fake, imageInput)).rejects.toMatchObject({ code: "TRANSCRIPTION_FAILED" });
    expect(fake.visionCalls).toHaveLength(2);
    expect(fake.chatCalls).toHaveLength(0);
  });

  it("结构化首次 schema 失败时把 issues 放入重试提示，第二次成功", async () => {
    const fake = new FakeLLMProvider();
    fake.visionResults.push(
      JSON.stringify({ doc_type: "lab_report", content_md: "空腹血糖 8.9", doc_date: null })
    );
    fake.chatResults.push(
      JSON.stringify({ payload: { wrong: true }, facts: [{ category: "bad" }] }),
      JSON.stringify({ payload: { items: [] }, facts: [] })
    );

    const result = await parseDocument(fake, imageInput);

    expect(result.status).toBe("done");
    expect(result.payload).toEqual({ items: [] });
    expect(fake.chatCalls).toHaveLength(2);
    expect(fake.chatCalls[1].messages.map((message) => message.content).join("\n")).toContain("issues");
    expect(fake.chatCalls[1].messages.map((message) => message.content).join("\n")).toContain("category");
    expect(fake.chatCalls[1].messages.map((message) => message.content).join("\n")).not.toContain("AQID");
  });

  it("facts 使用 envelope 日期、忽略模型 name_norm，并丢弃无引用事实", async () => {
    const fake = new FakeLLMProvider();
    const content = "报告日期 2026-03-14\n空腹血糖 8.9";
    fake.visionResults.push(JSON.stringify({ doc_type: "lab_report", doc_date: "2026-03-14", content_md: content }));
    fake.chatResults.push(
      JSON.stringify({
        payload: { items: [] },
        facts: [
          {
            category: "lab",
            name: "FPG",
            name_norm: "fabricated",
            value_num: 8.9,
            source_quote: "空腹血糖 8.9",
          },
          { category: "other", name: "未知指标", source_quote: "不存在的引用" },
        ],
      })
    );

    const result = await parseDocument(fake, imageInput);

    expect(result.facts).toHaveLength(1);
    expect(result.facts[0]).toMatchObject({
      name: "FPG",
      name_norm: "glucose_fasting",
      fact_date: "2026-03-14",
      source_quote: "空腹血糖 8.9",
    });
    expect(result.facts[0].char_start).toBe(content.indexOf("空腹血糖 8.9"));
    expect(result.facts[0].char_end).toBe(content.indexOf("空腹血糖 8.9") + "空腹血糖 8.9".length);
  });

  it("无日期 envelope 与 fact 的事实被丢弃", async () => {
    const fake = new FakeLLMProvider();
    fake.visionResults.push(JSON.stringify({ doc_type: "other", content_md: "无日期事实" }));
    fake.chatResults.push(JSON.stringify({ payload: {}, facts: [{ category: "other", name: "事实", source_quote: "无日期事实" }] }));

    const result = await parseDocument(fake, imageInput);

    expect(result.status).toBe("done");
    expect(result.facts).toEqual([]);
  });

  it("导出带稳定 code 的 ParseError", () => {
    const error = new ParseError("STRUCTURE_FAILED", "structure failed");
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe("STRUCTURE_FAILED");
    expect(error.message).toBe("structure failed");
  });
});
