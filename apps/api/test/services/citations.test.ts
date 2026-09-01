import { describe, expect, it } from "vitest";
import { citationSchema, type Citation } from "@medory/shared";
import {
  CitationError,
  buildCitationSources,
  findCitableChunkId,
  parseCitationMarkers,
  type CitationSource,
} from "../../src/services/citations";
import { CrossMemberLeakError, type RetrievalChunk } from "../../src/services/retrieval";

// 纯函数单测：不碰 D1 / Vectorize / 模型，也不构造真实检索结果。
const MEMBER_A = "member-a";
const MEMBER_B = "member-b";

function makeCitation(overrides: Partial<Citation> = {}): Citation {
  return {
    doc_id: "doc-a",
    chunk_id: "doc-a:0",
    doc_name: "化验单.jpg",
    doc_date: "2026-03-01",
    quote: "空腹血糖 8.9 mmol/L",
    char_start: 0,
    char_end: 19,
    ...overrides,
  };
}

function makeSource(overrides: Partial<CitationSource> = {}): CitationSource {
  const citation = overrides.citation ?? makeCitation();
  return {
    citation,
    member_id: overrides.member_id ?? MEMBER_A,
    document_id: overrides.document_id ?? citation.doc_id,
    chunk_id: overrides.chunk_id ?? citation.chunk_id,
  };
}

function sourceMap(...sources: CitationSource[]): Map<string, CitationSource> {
  return new Map(sources.map((source) => [source.chunk_id, source]));
}

function makeChunk(overrides: Partial<RetrievalChunk> = {}): RetrievalChunk {
  return {
    chunk_id: "doc-a:0",
    document_id: "doc-a",
    member_id: MEMBER_A,
    text: "空腹血糖 8.9 mmol/L",
    doc_name: "化验单.jpg",
    doc_date: "2026-03-01",
    char_start: 0,
    char_end: 19,
    score: 0.9,
    ...overrides,
  };
}

const sourcesForA = sourceMap(
  makeSource(),
  makeSource({
    citation: makeCitation({ chunk_id: "doc-a:1", quote: "餐后血糖 11.2 mmol/L", char_start: 20, char_end: 40 }),
  }),
);

describe("parseCitationMarkers · 接受与展示", () => {
  it("返回引用元数据并从展示内容里移除标记（周围空白原样保留）", () => {
    const result = parseCitationMarkers('血糖偏高 <cite id="doc-a:0"/>', sourcesForA);

    expect(result.content).toBe("血糖偏高 ");
    expect(result.citations).toHaveLength(1);
    expect(result.citations[0].chunk_id).toBe("doc-a:0");
    expect(result.citations[0]).toEqual(makeCitation());
    // 写入侧必须过读取侧的同一 schema，否则整轮引用会在读取时静默变空
    expect(citationSchema.parse(result.citations[0])).toEqual(result.citations[0]);
  });

  it("标记出现在句中时只删标记本身，不吞掉两侧字符与换行", () => {
    const result = parseCitationMarkers('结论 A <cite id="doc-a:0"/>与结论 B\n第二行 <cite id="doc-a:1"/>。', sourcesForA);

    expect(result.content).toBe("结论 A 与结论 B\n第二行 。");
    expect(result.citations.map((citation) => citation.chunk_id)).toEqual(["doc-a:0", "doc-a:1"]);
  });

  it("按首次出现顺序返回并对重复 id 去重", () => {
    const result = parseCitationMarkers('a<cite id="doc-a:1"/>b<cite id="doc-a:0"/>c<cite id="doc-a:1"/>', sourcesForA);

    expect(result.citations.map((citation) => citation.chunk_id)).toEqual(["doc-a:1", "doc-a:0"]);
    expect(result.content).toBe("abc");
  });

  it("无标记时正文原样返回、引用为空", () => {
    const text = "普通回答，没有任何标记。";
    expect(parseCitationMarkers(text, sourcesForA)).toEqual({ content: text, citations: [] });
  });

  it("近似形态不被当成合法引用，且不静默落库 —— 一律硬失败", () => {
    // 只接受精确 <cite id="…"/>。近似形态若原样留在正文，会被落进 messages.content
    // 并在下一轮作为历史回灌给模型（强化坏格式），同时答案保留论断却丢了出处。
    const variants = [
      "<cite id='doc-a:0'/>",
      '<cite id="doc-a:0" />',
      '<cite  id="doc-a:0"/>',
      '<cite id="doc-a:0"></cite>',
      '<CITE id="doc-a:0"/>',
      "<cite id=doc-a:0/>",
      '<cite id = "doc-a:0"/>',
    ];

    for (const variant of variants) {
      expect(() => parseCitationMarkers(`结论 ${variant}`, sourcesForA)).toThrow("CITATION_NOT_ALLOWED");
    }
  });

  it("合法标记与近似标记混在一句里也整轮拒绝", () => {
    expect(() =>
      parseCitationMarkers('结论 A <cite id="doc-a:0"/>；结论 B <cite id="doc-a:1" />', sourcesForA),
    ).toThrow("CITATION_NOT_ALLOWED");
  });

  it("模型照抄 prompt 占位 chunkId 时同样拒绝，不落库占位标记", () => {
    expect(() => parseCitationMarkers('结论 <cite id="chunkId"/>', sourcesForA)).toThrow("CITATION_NOT_ALLOWED");
  });

  it("正文里与 cite 无关的尖括号内容不受影响", () => {
    const text = "参考区间 <3.9 mmol/L；`<div id=\"x\">` 不是引用标记。";
    expect(parseCitationMarkers(text, sourcesForA)).toEqual({ content: text, citations: [] });
  });
});

describe("parseCitationMarkers · 白名单与 fail closed", () => {
  it("拒绝不在来源映射里的引用标记", () => {
    expect(() => parseCitationMarkers('回答 <cite id="member-b:0"/>', sourcesForA)).toThrow("CITATION_NOT_ALLOWED");
  });

  it("空来源映射（无资料场景）下出现任何标记一律拒绝", () => {
    expect(() => parseCitationMarkers('回答 <cite id="doc-a:0"/>', new Map())).toThrow(CitationError);
  });

  it("空 id 同样拒绝，不当成「无引用」放过", () => {
    expect(() => parseCitationMarkers('回答 <cite id=""/>', sourcesForA)).toThrow("CITATION_NOT_ALLOWED");
  });

  it("无可引用来源时的空 id 是模型噪声：剥离放过，不因此丢掉整条回答", () => {
    // 线上实测（验收第 2 轮）：零资料成员轮次里模型偶发输出 <cite id=""/>，
    // 抛错会让已流式送达用户的整条回答不落库、界面从答案突变成错误。
    // 本轮没有任何来源 ⇒ 空标记不可能"丢掉出处"（压根没有出处），剥离即可。
    expect(parseCitationMarkers('本次回答未参考个人健康资料 <cite id=""/>。', new Map())).toEqual({
      content: "本次回答未参考个人健康资料 。",
      citations: [],
    });
  });

  it("无可引用来源时空白 id 与空 id 同等处理（模型填了空格也不该丢回答）", () => {
    expect(parseCitationMarkers('结论 <cite id="   "/>。', new Map())).toEqual({
      content: "结论 。",
      citations: [],
    });
  });

  it("无可引用来源时的近似形态空 id 仍整轮拒绝（放行不得扩大到探针之外）", () => {
    for (const variant of ['<cite id="" />', "<cite id=''/>", '<cite id=""></cite>']) {
      expect(() => parseCitationMarkers(`结论 ${variant}`, new Map())).toThrow("CITATION_NOT_ALLOWED");
    }
  });

  it("抛出的错误只含稳定错误码，不含模型原文或成员数据", () => {
    let caught: unknown;
    try {
      parseCitationMarkers('妈妈的空腹血糖偏高 <cite id="member-b:7"/>', sourcesForA);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(CitationError);
    const error = caught as CitationError;
    expect(error.code).toBe("CITATION_NOT_ALLOWED");
    expect(error.message).toBe("CITATION_NOT_ALLOWED");
    expect(JSON.stringify(error)).not.toContain("member-b");
    expect(JSON.stringify(error)).not.toContain("妈妈");
    expect(JSON.stringify(error)).not.toContain("血糖");
  });

  it("来源映射掺入另一成员 → 整轮拒绝（宁可报错，不可串档）", () => {
    const mixed = sourceMap(
      makeSource(),
      makeSource({ member_id: MEMBER_B, citation: makeCitation({ doc_id: "doc-b", chunk_id: "doc-b:0" }) }),
    );

    expect(() => parseCitationMarkers('回答 <cite id="doc-a:0"/>', mixed)).toThrow("CITATION_NOT_ALLOWED");
    // 即使这一轮模型没输出任何标记，被污染的来源集合本身就是终止条件
    expect(() => parseCitationMarkers("回答里没有标记", mixed)).toThrow("CITATION_NOT_ALLOWED");
  });
});

const invalidSources: Array<[string, Map<string, CitationSource>]> = [
  [
    "映射键与 source.chunk_id 不一致",
    new Map([["doc-a:0", makeSource({ citation: makeCitation({ chunk_id: "doc-a:1" }) })]]),
  ],
  [
    "citation.chunk_id 与映射键不一致",
    new Map([["doc-a:0", makeSource({ citation: makeCitation({ chunk_id: "doc-a:9" }), chunk_id: "doc-a:0" })]]),
  ],
  ["citation.doc_id 与 source.document_id 不一致", new Map([["doc-a:0", makeSource({ document_id: "doc-z" })]])],
  ["member_id 缺失", new Map([["doc-a:0", makeSource({ member_id: "" })]])],
  ["document_id 缺失", new Map([["doc-a:0", makeSource({ document_id: "" })]])],
  ["quote 为空串（不过 citationSchema）", new Map([["doc-a:0", makeSource({ citation: makeCitation({ quote: "" }) })]])],
  ["doc_name 为空串", new Map([["doc-a:0", makeSource({ citation: makeCitation({ doc_name: "" }) })]])],
  ["char_start 为负数", new Map([["doc-a:0", makeSource({ citation: makeCitation({ char_start: -1 }) })]])],
];

describe("parseCitationMarkers · 来源 metadata 完整性", () => {
  it.each(invalidSources)("非法来源（%s）→ 拒绝整轮引用", (_name, sources) => {
    expect(() => parseCitationMarkers('回答 <cite id="doc-a:0"/>', sources)).toThrow("CITATION_NOT_ALLOWED");
  });
});

describe("buildCitationSources", () => {
  it("每个片段一条来源，键为 chunk_id，冗余归属字段与 citation 一致", () => {
    const sources = buildCitationSources(MEMBER_A, [
      makeChunk(),
      makeChunk({
        chunk_id: "doc-b:2",
        document_id: "doc-b",
        doc_name: "门诊记录.pdf",
        doc_date: null,
        text: "门诊记录正文",
        char_start: 30,
        char_end: 60,
      }),
    ]);

    expect([...sources.keys()]).toEqual(["doc-a:0", "doc-b:2"]);
    expect(sources.get("doc-b:2")).toEqual({
      citation: {
        doc_id: "doc-b",
        chunk_id: "doc-b:2",
        doc_name: "门诊记录.pdf",
        doc_date: null,
        quote: "门诊记录正文",
        char_start: 30,
        char_end: 60,
      },
      member_id: MEMBER_A,
      document_id: "doc-b",
      chunk_id: "doc-b:2",
    });
    for (const entry of sources.values()) expect(citationSchema.parse(entry.citation)).toEqual(entry.citation);
  });

  it("片段归属另一成员 → 抛 CrossMemberLeakError（与 chat-context 的断言各自独立）", () => {
    expect(() => buildCitationSources(MEMBER_A, [makeChunk({ member_id: MEMBER_B })])).toThrow(CrossMemberLeakError);
  });

  it("正文或文件名为空的片段构不成合法引用，不纳入可引用集合", () => {
    const sources = buildCitationSources(MEMBER_A, [
      makeChunk(),
      makeChunk({ chunk_id: "doc-a:1", text: "" }),
      makeChunk({ chunk_id: "doc-a:2", doc_name: "" }),
    ]);

    expect([...sources.keys()]).toEqual(["doc-a:0"]);
  });
});

describe("findCitableChunkId", () => {
  // 检索命中顺序即分数降序；重叠区间（分块有 100 字重叠）取第一个命中，保持确定性。
  const chunks = [
    makeChunk({ chunk_id: "doc-a:0", char_start: 0, char_end: 50 }),
    makeChunk({ chunk_id: "doc-a:1", char_start: 40, char_end: 90 }),
  ];

  it("fact 偏移落在片段区间内 → 返回该片段 id；重叠时取检索顺序的第一个", () => {
    expect(findCitableChunkId({ document_id: "doc-a", char_start: 42, char_end: 48 }, chunks)).toBe("doc-a:0");
    expect(findCitableChunkId({ document_id: "doc-a", char_start: 60, char_end: 70 }, chunks)).toBe("doc-a:1");
  });

  it("跨越片段边界、属于别的文档或偏移缺失 → 不可引用", () => {
    expect(findCitableChunkId({ document_id: "doc-a", char_start: 45, char_end: 95 }, chunks)).toBeNull();
    expect(findCitableChunkId({ document_id: "doc-z", char_start: 0, char_end: 10 }, chunks)).toBeNull();
    expect(findCitableChunkId({ document_id: "doc-a", char_start: null, char_end: 10 }, chunks)).toBeNull();
    expect(findCitableChunkId({ document_id: "doc-a", char_start: 0, char_end: null }, chunks)).toBeNull();
  });
});
