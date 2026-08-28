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

  it("宽表格首块把表头计入预算，仍不超过 1200 正文字符", () => {
    const cols = Array.from({ length: 14 }, (_v, i) => `检验项目名${i}`.padEnd(20, "占"));
    const header = `| ${cols.join(" | ")} |\n|${cols.map(() => "---").join("|")}|`;
    const rows = Array.from({ length: 40 }, (_v, r) =>
      `| ${cols.map((_c, i) => `值${r}_${i}`.padEnd(14, "占")).join(" | ")} |`
    ).join("\n");
    const content = `${header}\n${rows}`;
    // 用例前提：表头必须足够长，否则 MAX 余量会掩盖预算漏洞（原实现表头仅 32 字符故侥幸通过）
    expect(header.length).toBeGreaterThan(250);

    const chunks = chunkMarkdown(content, context);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.source_text.length).toBeLessThanOrEqual(1200);
      expect(content.slice(chunk.char_start, chunk.char_end)).toBe(chunk.source_text);
    }
  });

  it("单行长度超过上限的表格被硬切到 1200 以内", () => {
    const content = `| 项目 | 说明 |\n|---|---|\n| 指标 | ${"描".repeat(2000)} |\n| 指标2 | 短 |`;

    const chunks = chunkMarkdown(content, context);

    // 循环前先钉住非空（同 describe 另外三个循环用例都有）：空数组会让下面的块长与
    // offset 断言真空为真，「超长行整块放弃」这类丢正文的变异就会静默存活。
    expect(chunks.length).toBeGreaterThan(0);
    for (const chunk of chunks) {
      expect(chunk.source_text.length).toBeLessThanOrEqual(1200);
      expect(content.slice(chunk.char_start, chunk.char_end)).toBe(chunk.source_text);
    }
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

describe("chunkMarkdown 边界输入不变式", () => {
  const wideCols = Array.from({ length: 14 }, (_v, i) => `检验项目名${i}`.padEnd(20, "占"));
  const wideHeader = `| ${wideCols.join(" | ")} |\n|${wideCols.map(() => "---").join("|")}|`;
  const wideRows = Array.from({ length: 40 }, (_v, r) =>
    `| ${wideCols.map((_c, i) => `值${r}_${i}`.padEnd(14, "占")).join(" | ")} |`
  ).join("\n");

  const cases: Array<[string, string]> = [
    ["CRLF 行尾", "# 标题\r\n\r\n第一段。\r\n第二段。\r\n"],
    ["无标题纯表格", `| 项目 | 结果 |\n|---|---|\n${Array.from({ length: 90 }, (_v, i) => `| 指标${i} | ${i} |`).join("\n")}`],
    ["仅表头无数据行", "| 项目 | 结果 |\n|---|---|"],
    ["散文与表格交界", `${"叙述句。".repeat(200)}\n| 项目 | 结果 |\n|---|---|\n| 指标 | 1 |\n${"结论句。".repeat(200)}`],
    ["表格后接标题", `| 项目 | 结果 |\n|---|---|\n| 指标 | 1 |\n## 小结\n${"小结正文。".repeat(150)}`],
    ["宽表格", `${wideHeader}\n${wideRows}`],
    ["超长单行表格", `| 项目 | 说明 |\n|---|---|\n| 指标 | ${"描".repeat(2000)} |\n| 指标2 | 短 |`],
    ["无标点长文", "字".repeat(5000)],
  ];

  it.each(cases)("%s：offset 与原文严格对齐且块长有上界", (_name, content) => {
    const chunks = chunkMarkdown(content, context);

    expect(chunks.length).toBeGreaterThan(0);
    chunks.forEach((chunk, index) => {
      // 引用溯源不变式：char_start/char_end 必须是 content_md 的真实偏移
      expect(content.slice(chunk.char_start, chunk.char_end)).toBe(chunk.source_text);
      expect(chunk.source_text.length).toBeLessThanOrEqual(1200);
      expect(chunk.seq).toBe(index);
    });
  });

  it.each(cases)("%s：全文逐字符被覆盖，无缺口", (_name, content) => {
    const covered = new Uint8Array(content.length);
    for (const chunk of chunkMarkdown(content, context)) {
      for (let i = chunk.char_start; i < chunk.char_end; i += 1) covered[i] = 1;
    }
    const firstGap = covered.indexOf(0);
    expect(firstGap).toBe(-1);
  });

  it.each(cases)("%s：重复调用逐字节一致（Vectorize ID 由 seq 派生，必须确定）", (_name, content) => {
    expect(chunkMarkdown(content, context)).toEqual(chunkMarkdown(content, context));
  });
});
