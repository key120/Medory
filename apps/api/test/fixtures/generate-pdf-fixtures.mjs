// 生成 PDF 文本层测试 fixture（Task 8）。产物 text.pdf / scanned.pdf 均为
// 纯 ASCII、仅 LF 的最小 PDF：内容为无隐私的合成英文占位文本，绝非真实医疗文件。
//
// 为什么纯 ASCII + 仅 LF：测试运行在 @cloudflare/vitest-pool-workers（workerd），
// 无法用 node:fs 读磁盘；只能靠 Vite 的 `?raw` 把文件当 UTF-8 文本导入。纯 ASCII
// 文件经 UTF-8 解码再用 TextEncoder 编码可**逐字节还原**，PDF 交叉引用表的字节偏移
// 因而保持有效。仓库另配 .gitattributes 把 *.pdf 标为 binary，禁止 git 改写行尾。
//
// 重新生成：node apps/api/test/fixtures/generate-pdf-fixtures.mjs

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * 把一组「对象体」拼成合法 PDF。objectBodies[i] 是第 (i+1) 号对象在
 * `N 0 obj\n` 与 `\nendobj\n` 之间的正文。全程 ASCII，故字符串长度即字节长度，
 * xref 偏移与 startxref 可直接由累计长度得出。
 */
function assemblePdf(objectBodies) {
  let out = "%PDF-1.4\n";
  const offsets = [];
  objectBodies.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });

  const xrefStart = out.length;
  const size = objectBodies.length + 1; // +1：0 号自由对象
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const off of offsets) {
    // 每条 xref 记录恒为 20 字节：10 位偏移 + 空格 + 5 位代数 + 空格 + n + 空格 + \n
    xref += `${String(off).padStart(10, "0")} 00000 n \n`;
  }

  const trailer = `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return out + xref + trailer;
}

/** 把一段内容流文本包成带正确 /Length 的 stream 对象体（ASCII：长度即字节数）。 */
function contentStreamObject(streamData) {
  return `<< /Length ${streamData.length} >>\nstream\n${streamData}\nendstream`;
}

/** 由若干行文本生成一页的内容流：逐行 (text) Tj，行间下移 14 单位。 */
function textPageStream(lines) {
  const ops = ["BT", "/F1 12 Tf", "72 760 Td"];
  for (const line of lines) {
    ops.push(`(${line}) Tj`);
    ops.push("0 -14 Td");
  }
  ops.push("ET");
  return ops.join("\n");
}

// ---- text.pdf：两页，每页 ≥220 字可抽取文本（纯合成占位，无隐私）----
const page1Lines = [
  "Synthetic sample document page one line 01.",
  "This fixture exists only to test extraction.",
  "It contains no real or personal medical data.",
  "Numbers such as 12 34 56 are placeholders.",
  "The quick brown fox jumps over the lazy dog.",
  "Line six keeps the page above the threshold.",
];
const page2Lines = [
  "Synthetic sample document page two line 01.",
  "Second page verifies multi page merging works.",
  "Again there is no private information present.",
  "Placeholder values 78 90 12 mean nothing here.",
  "Pack my box with five dozen liquor jugs today.",
  "Final line pads page two past the limit as well.",
];

const textPdf = assemblePdf([
  "<< /Type /Catalog /Pages 2 0 R >>", // 1
  "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>", // 2
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>", // 3
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>", // 4
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>", // 5
  contentStreamObject(textPageStream(page1Lines)), // 6
  contentStreamObject(textPageStream(page2Lines)), // 7
]);

// ---- scanned.pdf：一页，内容流只画一个矩形、无任何文本操作符 → 抽不出文本 ----
const scannedStream = "0 0 612 792 re\nf";
const scannedPdf = assemblePdf([
  "<< /Type /Catalog /Pages 2 0 R >>", // 1
  "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", // 2
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>", // 3
  contentStreamObject(scannedStream), // 4
]);

// ---- cover-page.pdf：两页。第 1 页是文字极少的封面（远低于 200 字），第 2 页正文充足。
// 用于守住「首页封面不得把整份可用文档误判为无文本层」——判据必须按全文文本总量摊算，
// 而非要求每一页都独立达标。----
const coverLines = ["Health Checkup Report Cover Sheet Only."];
const coverBodyLines = Array.from(
  { length: 9 },
  (_v, i) => `Body line ${String(i + 1).padStart(2, "0")} carries substantive report content.`
);

const coverPagePdf = assemblePdf([
  "<< /Type /Catalog /Pages 2 0 R >>", // 1
  "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>", // 2
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>", // 3
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>", // 4
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>", // 5
  contentStreamObject(textPageStream(coverLines)), // 6
  contentStreamObject(textPageStream(coverBodyLines)), // 7
]);

writeFileSync(join(here, "text.pdf"), textPdf, "latin1");
writeFileSync(join(here, "scanned.pdf"), scannedPdf, "latin1");
writeFileSync(join(here, "cover-page.pdf"), coverPagePdf, "latin1");

// 便于人工核对页面文本长度是否达标
const glyphs1 = page1Lines.join("").length;
const glyphs2 = page2Lines.join("").length;
console.log(`text.pdf: ${textPdf.length} bytes, page1 glyphs=${glyphs1}, page2 glyphs=${glyphs2}`);
console.log(`scanned.pdf: ${scannedPdf.length} bytes, no text operators`);
console.log(
  `cover-page.pdf: ${coverPagePdf.length} bytes, cover glyphs=${coverLines.join("").length}, body glyphs=${coverBodyLines.join("").length}`
);
