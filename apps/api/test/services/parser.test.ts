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

  it("图片签名 URL 在 JSON 修正重试时保留，不回退字节且不混入解析结果", async () => {
    const fake = new FakeLLMProvider();
    const imageUrl = "https://storage.example.invalid/image.jpg?signature=private";
    fake.visionResults.push("invalid", JSON.stringify({ doc_type: "other", content_md: "原件内容" }));

    const result = await parseDocument(fake, { ...imageInput, imageUrl });

    expect(result.status).toBe("done");
    expect(fake.visionCalls).toHaveLength(2);
    for (const call of fake.visionCalls) {
      expect(call.url).toBe(imageUrl);
      expect(call.bytes).toBeUndefined();
      expect(call.mimeType).toBeUndefined();
    }
    expect(fake.visionCalls[1].prompt).toContain("上一次输出不是合法 JSON");
    expect(JSON.stringify(result)).not.toContain("signature=private");
  });

  it("图片 URL 两次调用失败不会再回退原件字节或追加重试", async () => {
    const fake = new FakeLLMProvider();
    const imageUrl = "https://storage.example.invalid/image.jpg?signature=private";
    fake.visionResults.push(new Error("LLM_HTTP_503"), new Error("LLM_HTTP_503"));

    await expect(parseDocument(fake, { ...imageInput, imageUrl })).rejects.toMatchObject({ code: "TRANSCRIPTION_FAILED" });
    expect(fake.visionCalls).toHaveLength(2);
    expect(fake.visionCalls.map((call) => call.url)).toEqual([imageUrl, imageUrl]);
    expect(fake.visionCalls.map((call) => call.bytes)).toEqual([undefined, undefined]);
    expect(fake.chatCalls).toHaveLength(0);
  });

  it("text PDF 不调用 vision", async () => {
    const fake = new FakeLLMProvider();
    fake.chatResults.push(
      JSON.stringify({ doc_type: "lab_report", content_md: "# PDF 转录", doc_date: null }),
      JSON.stringify({ payload: {}, facts: [] })
    );

    const result = await parseDocument(fake, { ...pdfInput, extractedPdfText: "# 已抽取文本" });

    expect(result.status).toBe("done");
    // 文本层 PDF 的正文以抽取原文为准，模型只负责 envelope 元数据
    expect(result.content_md).toBe("# 已抽取文本");
    expect(fake.visionCalls).toHaveLength(0);
    expect(fake.chatCalls).toHaveLength(2);
    expect(fake.chatCalls[0].messages.map((message) => message.content).join("\n")).toContain("# 已抽取文本");
  });

  it("模型截断正文时 text PDF 仍保留完整抽取原文", async () => {
    const fake = new FakeLLMProvider();
    const extracted = `## 第 1 页\n\n${"检验明细行 ".repeat(200)}`;
    fake.chatResults.push(
      JSON.stringify({
        doc_type: "lab_report",
        doc_date: "2026-03-14",
        institution: "浙一医院",
        content_md: "# 已截断",
      }),
      JSON.stringify({ payload: { items: [] }, facts: [] })
    );

    const result = await parseDocument(fake, { ...pdfInput, extractedPdfText: extracted });

    // content_md 是 Vectorize 的最终兜底，绝不能被模型静默截断
    expect(result.content_md).toBe(extracted);
    expect(result.doc_date).toBe("2026-03-14");
    expect(result.institution).toBe("浙一医院");
    expect(result.status).toBe("done");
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

  describe("transcription JSON escape", () => {
    it("首次转录提示要求合法 JSON 编码，解码后保留原文", async () => {
      const fake = new FakeLLMProvider();
      const content = '白细胞 8.99 × 10^9/L\n备注 "复查"，原文反斜杠 \\*';
      fake.visionResults.push(JSON.stringify({ doc_type: "other", content_md: content }));

      const result = await parseDocument(fake, imageInput);

      expect(result.content_md).toBe(content);
      expect(fake.visionCalls).toHaveLength(1);
      const prompt = fake.visionCalls[0].prompt;
      expect(prompt).toContain("JSON.parse");
      for (const escape of [String.raw`\n`, String.raw`\"`, String.raw`\\`]) {
        expect(prompt).toContain(escape);
      }
    });

    it("非法转义后附修正提示，只接受第二次合法 JSON 的全文", async () => {
      const fake = new FakeLLMProvider();
      const content = String.raw`PRIVATE_SOURCE_MARKER 检验报告\* 单位 10^9/L`;
      fake.visionResults.push(
        String.raw`{"doc_type":"other","content_md":"PRIVATE_SOURCE_MARKER 检验报告\* 单位 10^9/L"}`,
        JSON.stringify({ doc_type: "other", content_md: content }),
      );

      const result = await parseDocument(fake, imageInput);

      expect(result.status).toBe("done");
      expect(result.content_md).toBe(content);
      expect(fake.visionCalls).toHaveLength(2);
      expect(fake.chatCalls).toHaveLength(1);
      expect(fake.visionCalls[1].bytes).toBe(imageInput.bytes);
      expect(fake.visionCalls[1].mimeType).toBe(imageInput.mimeType);
      expect(fake.visionCalls[1].prompt).toContain("上一次输出不是合法 JSON");
      expect(fake.visionCalls[1].prompt).toContain("JSON.parse");
      expect(fake.visionCalls[1].prompt).not.toBe(fake.visionCalls[0].prompt);
      expect(fake.visionCalls[1].prompt).not.toContain("PRIVATE_SOURCE_MARKER");
    });

    it("两次非法转义仍拒绝，不修补正文或进入结构化", async () => {
      const fake = new FakeLLMProvider();
      const invalid = String.raw`{"doc_type":"other","content_md":"PRIVATE_SOURCE_MARKER 检验报告\*"}`;
      fake.visionResults.push(invalid, invalid);

      const error = await parseDocument(fake, imageInput).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ParseError);
      expect(error).toMatchObject({
        code: "TRANSCRIPTION_FAILED",
        diagnosticCode: "TRANSCRIPTION_JSON_INVALID",
        stage: "transcription",
      });
      expect((error as ParseError).message).not.toContain("PRIVATE_SOURCE_MARKER");
      expect(fake.visionCalls).toHaveLength(2);
      expect(fake.chatCalls).toHaveLength(0);
    });

    it("JSON 修正提示不包含 SyntaxError 的原始消息", async () => {
      const fake = new FakeLLMProvider();
      fake.visionResults.push(
        new SyntaxError("PRIVATE_ERROR_MARKER 模型输出中的患者信息"),
        JSON.stringify({ doc_type: "other", content_md: "完整转录" }),
      );

      const result = await parseDocument(fake, imageInput);

      expect(result.content_md).toBe("完整转录");
      expect(fake.visionCalls).toHaveLength(2);
      expect(fake.visionCalls[1].prompt).toContain("上一次输出不是合法 JSON");
      expect(fake.visionCalls[1].prompt).not.toContain("PRIVATE_ERROR_MARKER");
      expect(fake.visionCalls[1].prompt).not.toContain("患者信息");
    });

    it("HTTP 调用失败不误加 JSON 修正提示", async () => {
      const fake = new FakeLLMProvider();
      fake.visionResults.push(
        new Error("LLM_HTTP_503"),
        JSON.stringify({ doc_type: "other", content_md: "完整转录" }),
      );

      const result = await parseDocument(fake, imageInput);

      expect(result.content_md).toBe("完整转录");
      expect(fake.visionCalls).toHaveLength(2);
      expect(fake.visionCalls[1].prompt).toBe(fake.visionCalls[0].prompt);
      expect(fake.visionCalls[1].prompt).not.toContain("上一次输出不是合法 JSON");
    });

    it("schema 失败不误加 JSON 语法修正提示", async () => {
      const fake = new FakeLLMProvider();
      fake.visionResults.push(
        JSON.stringify({ doc_type: "other" }),
        JSON.stringify({ doc_type: "other", content_md: "完整转录" }),
      );

      const result = await parseDocument(fake, imageInput);

      expect(result.content_md).toBe("完整转录");
      expect(fake.visionCalls).toHaveLength(2);
      expect(fake.visionCalls[1].prompt).toBe(fake.visionCalls[0].prompt);
      expect(fake.visionCalls[1].prompt).not.toContain("上一次输出不是合法 JSON");
    });
  });

  it("转录两次失败抛 TRANSCRIPTION_FAILED", async () => {
    const fake = new FakeLLMProvider();
    fake.visionResults.push("not json", "still invalid");

    await expect(parseDocument(fake, imageInput)).rejects.toMatchObject({ code: "TRANSCRIPTION_FAILED" });
    expect(fake.visionCalls).toHaveLength(2);
    expect(fake.chatCalls).toHaveLength(0);
  });

  it("转录失败的错误消息不回写模型输出", async () => {
    const fake = new FakeLLMProvider();
    // 模型前置复述患者信息又输出非法 JSON：错误消息会落进 documents.parse_error
    fake.visionResults.push('患者张小美的报告 {"doc_type":', '仍然不是 JSON，患者张小美');

    const error = await parseDocument(fake, imageInput).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ParseError);
    expect((error as ParseError).code).toBe("TRANSCRIPTION_FAILED");
    expect((error as ParseError).message).not.toContain("张小美");
  });

  it("转录失败在 diagnosticCode 暴露子类型：非 JSON → TRANSCRIPTION_JSON_INVALID", async () => {
    const fake = new FakeLLMProvider();
    fake.visionResults.push("not json", "still not json");

    const error = await parseDocument(fake, imageInput).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ParseError);
    expect((error as ParseError).code).toBe("TRANSCRIPTION_FAILED");
    expect((error as ParseError).stage).toBe("transcription");
    // 顶层 code 仍稳定；子类型走 diagnosticCode，供 Queue 诊断日志读取（只含稳定码/字段路径，无隐私）
    expect((error as ParseError).diagnosticCode).toBe("TRANSCRIPTION_JSON_INVALID");
  });

  it("转录 JSON 合法但 schema 不符 → diagnosticCode 为 TRANSCRIPTION_SCHEMA_INVALID(字段路径)", async () => {
    const fake = new FakeLLMProvider();
    // 合法 JSON、缺必填 content_md：diagnosticCode 只暴露字段路径，不含模型输出内容
    fake.visionResults.push(JSON.stringify({ doc_type: "other" }), JSON.stringify({ doc_type: "other" }));

    const error = await parseDocument(fake, imageInput).catch((caught: unknown) => caught);

    expect((error as ParseError).code).toBe("TRANSCRIPTION_FAILED");
    expect((error as ParseError).diagnosticCode).toMatch(/^TRANSCRIPTION_SCHEMA_INVALID\(/);
    expect((error as ParseError).diagnosticCode).toContain("content_md");
  });

  it("不支持的 MIME 抛专用错误码", async () => {
    const fake = new FakeLLMProvider();

    await expect(
      parseDocument(fake, { bytes: new Uint8Array([1]).buffer, mimeType: "text/plain" })
    ).rejects.toMatchObject({ code: "UNSUPPORTED_MIME_TYPE" });
    expect(fake.chatCalls).toHaveLength(0);
    expect(fake.visionCalls).toHaveLength(0);
  });

  it("结构化首次 schema 失败时把 issues 放入重试提示，第二次成功", async () => {
    const fake = new FakeLLMProvider();
    fake.visionResults.push(
      JSON.stringify({ doc_type: "lab_report", content_md: "空腹血糖 8.9", doc_date: null })
    );
    fake.chatResults.push(
      JSON.stringify({ payload: { items: "不是数组" }, facts: [] }),
      JSON.stringify({ payload: { items: [] }, facts: [] })
    );

    const result = await parseDocument(fake, imageInput);

    expect(result.status).toBe("done");
    expect(result.payload).toEqual({ items: [] });
    expect(fake.chatCalls).toHaveLength(2);
    expect(fake.chatCalls[1].messages.map((message) => message.content).join("\n")).toContain("issues");
    expect(fake.chatCalls[1].messages.map((message) => message.content).join("\n")).toContain("items");
    expect(fake.chatCalls[1].messages.map((message) => message.content).join("\n")).not.toContain("AQID");
  });

  describe("structure JSON escape", () => {
    function structureSystemText(fake: FakeLLMProvider, callIndex = 0): string {
      const call = fake.chatCalls[callIndex];
      if (!call) throw new Error(`no chat call #${callIndex}`);
      const message = call.messages.find((item) => item.role === "system");
      return message?.content ?? "";
    }

    it("首次结构化 prompt 声明字符串字段的 JSON 编码要求，防非法转义", async () => {
      const fake = new FakeLLMProvider();
      fake.visionResults.push(
        JSON.stringify({ doc_type: "other", content_md: "白细胞 8.99 × 10^9/L" })
      );
      fake.chatResults.push(JSON.stringify({ payload: {}, facts: [] }));

      await parseDocument(fake, imageInput);

      const system = structureSystemText(fake, 0);
      expect(system).toContain("JSON 编码要求");
      expect(system).toContain("JSON.parse");
      for (const escape of [String.raw`\n`, String.raw`\"`, String.raw`\\`]) {
        expect(system).toContain(escape);
      }
    });

    it("非法 JSON 后附编码修正提示，不回灌模型输出或原始异常", async () => {
      const fake = new FakeLLMProvider();
      const content = "备注 复查 3.5";
      fake.visionResults.push(JSON.stringify({ doc_type: "other", content_md: content }));
      fake.chatResults.push(
        new SyntaxError("PRIVATE_ERROR_MARKER 模型输出中的患者信息"),
        JSON.stringify({ payload: {}, facts: [] })
      );

      const result = await parseDocument(fake, imageInput);

      expect(result.status).toBe("done");
      expect(fake.chatCalls).toHaveLength(2);
      const system = structureSystemText(fake, 1);
      expect(system).toContain("上一次输出不是合法 JSON");
      // 修正提示给出编码规则（与首次 prompt 同一纪律）
      for (const escape of [String.raw`\n`, String.raw`\"`, String.raw`\\`]) {
        expect(system).toContain(escape);
      }
      // 不回灌：原始异常消息与患者原文片段都不进提示
      expect(system).not.toContain("PRIVATE_ERROR_MARKER");
      expect(system).not.toContain("患者信息");
    });

    it("schema 失败与调用失败的提示不附编码修正（各自语义保持原样）", async () => {
      const fakeSchema = new FakeLLMProvider();
      // lab_report 的 payload schema 校验 items 为数组 → 触发 schema 失败分支
      fakeSchema.visionResults.push(
        JSON.stringify({ doc_type: "lab_report", content_md: "空腹血糖 8.9", doc_date: "2026-03-14" })
      );
      fakeSchema.chatResults.push(
        JSON.stringify({ payload: { items: "不是数组" }, facts: [] }),
        JSON.stringify({ payload: { items: [] }, facts: [] })
      );
      await parseDocument(fakeSchema, imageInput);
      expect(fakeSchema.chatCalls).toHaveLength(2);
      const schemaSystem = structureSystemText(fakeSchema, 1);
      expect(schemaSystem).toContain("上一次输出未通过 Zod 校验");
      expect(schemaSystem).not.toContain("上一次输出不是合法 JSON");

      const fakeCall = new FakeLLMProvider();
      fakeCall.visionResults.push(JSON.stringify({ doc_type: "other", content_md: "文本" }));
      fakeCall.chatResults.push(new Error("LLM_HTTP_503"), JSON.stringify({ payload: {}, facts: [] }));
      await parseDocument(fakeCall, imageInput);
      expect(fakeCall.chatCalls).toHaveLength(2);
      // 调用失败：重试请求必须与首次逐字一致（模型没产出过输出，不该谎称 JSON 错误）
      const firstMessages = fakeCall.chatCalls[0]!.messages;
      expect(fakeCall.chatCalls[1]!.messages).toEqual(firstMessages);
    });
  });

  it("单条畸形 fact 不连坐 payload 与同轮合法 fact", async () => {
    const fake = new FakeLLMProvider();
    const content = "空腹血糖 8.9\n总胆固醇 5.2";
    fake.visionResults.push(
      JSON.stringify({ doc_type: "lab_report", doc_date: "2026-03-14", content_md: content })
    );
    fake.chatResults.push(
      JSON.stringify({
        payload: { items: [{ name: "空腹血糖", value: 8.9 }] },
        facts: [
          // category 不在枚举内：只应丢这一条
          { category: "血糖类", name: "空腹血糖", value_num: 8.9, source_quote: "空腹血糖 8.9" },
          { category: "lab", name: "总胆固醇", value_num: 5.2, source_quote: "总胆固醇 5.2" },
        ],
      })
    );

    const result = await parseDocument(fake, imageInput);

    expect(result.status).toBe("done");
    expect(result.payload).toEqual({ items: [{ name: "空腹血糖", value: 8.9 }] });
    expect(result.facts).toHaveLength(1);
    expect(result.facts[0]).toMatchObject({ name: "总胆固醇", name_norm: "cholesterol_total" });
    // 坏 fact 属于可丢弃降级，不该额外烧一轮模型调用
    expect(fake.chatCalls).toHaveLength(1);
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
