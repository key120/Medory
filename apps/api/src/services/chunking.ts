import type { DocType } from "@medory/shared";
import { DOC_TYPE_LABELS } from "@medory/shared";

export interface ChunkContext {
  memberName: string;
  docDate: string | null;
  institution: string | null;
  department: string | null;
  docType: DocType;
}

export interface ChunkDraft {
  seq: number;
  text: string;
  source_text: string;
  char_start: number;
  char_end: number;
}

const TARGET = 800;
const MAX = 1200;
const OVERLAP = 100;

function contextHeader(input: ChunkContext): string {
  const place = [input.institution, input.department].filter(Boolean).join(" ") || "机构未知";
  return `[${input.memberName} · ${input.docDate ?? "日期未知"} · ${place} · ${DOC_TYPE_LABELS[input.docType]}]`;
}

interface LineRange {
  text: string;
  start: number;
  end: number;
}

interface SourceRange {
  start: number;
  end: number;
  tableHeader?: string;
  includesTableHeader?: boolean;
}

function linesOf(content: string): LineRange[] {
  const lines: LineRange[] = [];
  let start = 0;
  while (start < content.length) {
    const newline = content.indexOf("\n", start);
    const end = newline === -1 ? content.length : newline + 1;
    lines.push({ text: content.slice(start, end), start, end });
    start = end;
  }
  return lines;
}

function isHeading(line: LineRange): boolean {
  return /^#{1,6}\s/.test(line.text);
}

function isTableLine(line: LineRange): boolean {
  const value = line.text.trim();
  return value.startsWith("|") && value.endsWith("|");
}

function isBoundary(content: string, position: number): boolean {
  if (position <= 0 || position >= content.length) return false;
  const previous = content[position - 1];
  return previous === "\n" || /[。！？；.!?;：:]$/.test(previous);
}

function findCut(content: string, start: number, end: number, desired: number, maxLength: number): number {
  if (end - start <= desired) return end;

  const hardLimit = Math.min(end, start + maxLength);
  const desiredPosition = Math.min(hardLimit, start + desired);
  const lowerBound = start + Math.max(1, Math.floor(desired * 0.5));

  for (let position = desiredPosition; position >= lowerBound; position -= 1) {
    if (isBoundary(content, position)) return position;
  }
  for (let position = desiredPosition + 1; position <= hardLimit; position += 1) {
    if (isBoundary(content, position)) return position;
  }
  return hardLimit;
}

/** Split a normal (non-table) source range while retaining exact source offsets. */
function splitNormal(content: string, start: number, end: number): SourceRange[] {
  if (start >= end) return [];

  const ranges: SourceRange[] = [];
  let cursor = start;
  let first = true;
  while (cursor < end) {
    const sourceStart = first ? cursor : Math.max(start, cursor - OVERLAP);
    const desiredLength = TARGET;
    const maxLength = MAX;
    const cut = findCut(content, sourceStart, end, desiredLength, maxLength);
    ranges.push({ start: sourceStart, end: cut });
    if (cut >= end) break;
    cursor = cut;
    first = false;
  }
  return ranges;
}

/**
 * 选定表格续块的结束偏移。预算一律从 `sourceStart` 起算：首块的 source_text 从物理
 * 表头开始，表头必须占用 MAX 预算，否则块长上界会变成 MAX + 表头长度。
 * 调用方保证 `rows[startIndex].end - sourceStart <= MAX`（超长单行另走硬切）。
 */
function chooseTableEnd(rows: LineRange[], startIndex: number, tableEnd: number, sourceStart: number): number {
  if (tableEnd - sourceStart <= MAX) return tableEnd;

  const targetEnd = sourceStart + TARGET;
  const maxEnd = sourceStart + MAX;
  let selected = rows[startIndex].end;
  for (let index = startIndex; index < rows.length; index += 1) {
    const candidate = rows[index].end;
    if (candidate > maxEnd) break;
    selected = candidate;
    if (candidate >= targetEnd) break;
  }
  return selected;
}

/** Split a table on complete physical lines; repeated headers never enter source_text. */
function splitTable(content: string, tableLines: LineRange[]): SourceRange[] {
  if (tableLines.length < 3) return splitNormal(content, tableLines[0].start, tableLines.at(-1)?.end ?? tableLines[0].end);

  const tableStart = tableLines[0].start;
  const tableEnd = tableLines.at(-1)!.end;
  const headerEnd = tableLines[1].end;
  const header = content.slice(tableStart, headerEnd).trimEnd();
  const rows = tableLines.slice(2);
  if (tableEnd - tableStart <= MAX) {
    return [{ start: tableStart, end: tableEnd, tableHeader: header, includesTableHeader: true }];
  }

  const ranges: SourceRange[] = [];
  let startIndex = 0;
  while (startIndex < rows.length) {
    const includesTableHeader = startIndex === 0;
    const sourceStart = includesTableHeader ? tableStart : rows[startIndex].start;

    // 整行放不进预算（超长单元格，或首块的表头+首行已超限）：改按字符硬切。
    // 宁可切断表格行，也不能产出超限块——embedding 侧的 truncate_inputs 会静默丢尾，
    // 而 source_text 仍宣称覆盖完整范围，尾部内容将永远召不回。
    if (rows[startIndex].end - sourceStart > MAX) {
      const hardCuts = splitNormal(content, sourceStart, rows[startIndex].end);
      hardCuts.forEach((cut, cutIndex) => {
        ranges.push({
          ...cut,
          tableHeader: header,
          // 只有从 tableStart 起的第一段才物理包含表头
          includesTableHeader: includesTableHeader && cutIndex === 0,
        });
      });
      startIndex += 1;
      continue;
    }

    const end = chooseTableEnd(rows, startIndex, tableEnd, sourceStart);
    ranges.push({ start: sourceStart, end, tableHeader: header, includesTableHeader });
    if (end >= tableEnd) break;

    // 续块从「距上一块尾部约 OVERLAP」的整行开始；已被上一块覆盖完的行直接跳过。
    const overlapTarget = end - OVERLAP;
    let nextIndex = startIndex + 1;
    while (nextIndex < rows.length && rows[nextIndex].end <= overlapTarget) nextIndex += 1;
    startIndex = nextIndex;
  }
  return ranges;
}

function sectionRanges(content: string, lines: LineRange[]): Array<{ start: number; end: number }> {
  if (content.length === 0) return [];
  if (lines.length === 0) return [{ start: 0, end: content.length }];

  const starts = lines.reduce<number[]>((result, line, index) => {
    if (isHeading(line)) result.push(index);
    return result;
  }, []);
  if (starts.length === 0) return [{ start: 0, end: content.length }];

  const ranges: Array<{ start: number; end: number }> = [];
  if (starts[0] > 0) ranges.push({ start: 0, end: lines[starts[0]].start });
  for (let index = 0; index < starts.length; index += 1) {
    ranges.push({
      start: lines[starts[index]].start,
      end: index + 1 < starts.length ? lines[starts[index + 1]].start : content.length,
    });
  }
  return ranges;
}

function rangesForSection(content: string, section: { start: number; end: number }, lines: LineRange[]): SourceRange[] {
  const sectionLines = lines.filter((line) => line.start >= section.start && line.end <= section.end);
  if (sectionLines.length === 0) return splitNormal(content, section.start, section.end);

  const result: SourceRange[] = [];
  let cursor = section.start;
  let index = 0;
  while (index < sectionLines.length) {
    if (!isTableLine(sectionLines[index])) {
      const normalStart = cursor;
      while (index < sectionLines.length && !isTableLine(sectionLines[index])) index += 1;
      const normalEnd = index < sectionLines.length ? sectionLines[index].start : section.end;
      result.push(...splitNormal(content, normalStart, normalEnd));
      cursor = normalEnd;
      continue;
    }

    const tableStartIndex = index;
    while (index < sectionLines.length && isTableLine(sectionLines[index])) index += 1;
    const tableLines = sectionLines.slice(tableStartIndex, index);
    result.push(...splitTable(content, tableLines));
    cursor = tableLines.at(-1)!.end;
  }
  if (cursor < section.end) result.push(...splitNormal(content, cursor, section.end));
  return result;
}

export function chunkMarkdown(content: string, context: ChunkContext): ChunkDraft[] {
  if (content.length === 0) return [];
  const header = contextHeader(context);
  const lines = linesOf(content);
  const ranges = sectionRanges(content, lines).flatMap((section) => rangesForSection(content, section, lines));

  return ranges.map((range, seq) => {
    const sourceText = content.slice(range.start, range.end);
    // A continuation table range starts at a data row, so the physical header is not in
    // its source text. Re-attach the header for embedding only: it must never enter
    // source_text or shift char offsets, which citations resolve against.
    const repeatedHeader = range.tableHeader && !range.includesTableHeader ? `${range.tableHeader}\n` : "";
    return {
      seq,
      text: `${header}\n${repeatedHeader}${sourceText}`,
      source_text: sourceText,
      char_start: range.start,
      char_end: range.end,
    };
  });
}
