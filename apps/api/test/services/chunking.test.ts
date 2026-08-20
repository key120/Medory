import { describe, expect, it } from "vitest";
import { chunkMarkdown, type ChunkContext } from "../../src/services/chunking";

const context: ChunkContext = {
  memberName: "妈妈",
  docDate: "2026-03-14",
  institution: "浙一医院",
  department: "内分泌科",
  docType: "lab_report",
};

describe("chunkMarkdown", () => {
  it("短文档产生一个带上下文头的块", () => {
    const content = "# 检验报告\n\n空腹血糖 8.9 mmol/L";
    const chunks = chunkMarkdown(content, context);

    expect(chunks).toHaveLength(1);
    expect(chunks[0].text.startsWith("[妈妈 · 2026-03-14 · 浙一医院 内分泌科 · 化验单]")).toBe(true);
    expect(chunks[0].char_start).toBe(0);
    expect(chunks[0].char_end).toBeGreaterThan(0);
    expect(content.slice(chunks[0].char_start, chunks[0].char_end)).toBe(chunks[0].source_text);
  });

  it("超长普通段落不超过 1200 正文字符并约 100 字重叠", () => {
    const content = Array.from({ length: 1800 }, (_v, i) => String(i % 10)).join("");
    const chunks = chunkMarkdown(content, context);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.source_text.length).toBeLessThanOrEqual(1200);
      expect(content.slice(chunk.char_start, chunk.char_end)).toBe(chunk.source_text);
    }
    expect(chunks[0].source_text.slice(-100)).toBe(chunks[1].source_text.slice(0, 100));
  });

  it("表格分块为 embedding 重复表头，但 source_text/offset 仍是连续原文范围", () => {
    const header = "| 项目 | 结果 | 单位 |\n|---|---:|---|";
    const rows = Array.from({ length: 80 }, (_v, i) => `| 指标${i} | ${i} | mmol/L |`).join("\n");
    const content = `${header}\n${rows}`;
    const chunks = chunkMarkdown(content, context);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.text).toContain("| 项目 | 结果 | 单位 |");
      expect(content.slice(chunk.char_start, chunk.char_end)).toBe(chunk.source_text);
      expect(chunk.source_text.length).toBeLessThanOrEqual(1200);
    }
    expect(chunks[1].char_start).toBeLessThan(chunks[0].char_end);
  });

  it("缺省上下文使用稳定的日期与机构占位", () => {
    const chunks = chunkMarkdown("正文", {
      ...context,
      docDate: null,
      institution: null,
      department: null,
      docType: "other",
    });
    expect(chunks[0].text).toContain("[妈妈 · 日期未知 · 机构未知 · 其他]");
  });
});
