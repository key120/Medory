import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { citationSchema, type MemberDetail, type Message } from "@medory/shared";
import { buildChatPrompt } from "../../src/services/chat-context";
import { historicalSourcesSection, sourceContinuityRules } from "../../src/prompts/chat";
import {
  CrossMemberLeakError,
  type RetrievalChunk,
  type RetrievalFact,
  type RetrievalResult,
} from "../../src/services/retrieval";

// 纯函数单测：不碰 D1 / Vectorize / 模型。时间拨到固定时刻使「年龄」渲染确定
// （+08:00 日历日 = 2026-08-26）。本文件不注册用户，故 fake timers 无 JWT iat 顾虑。
const NOW = Date.UTC(2026, 7, 26, 12, 0, 0);
const MEMBER_A = "member-a";
const MEMBER_B = "member-b";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

function makeMember(overrides: Partial<MemberDetail> = {}): MemberDetail {
  return {
    id: MEMBER_A,
    name: "妈妈",
    gender: "female",
    birth_date: "1968-05-02",
    height_cm: 162,
    weight_kg: 58,
    blood_type: "A",
    chronic_conditions: ["2型糖尿病", "高血压"],
    allergies: ["青霉素"],
    long_term_meds: ["二甲双胍"],
    notes: "近期偶发头晕",
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeChunk(overrides: Partial<RetrievalChunk> = {}): RetrievalChunk {
  return {
    chunk_id: "doc-a:0",
    document_id: "doc-a",
    member_id: MEMBER_A,
    text: "检验报告正文片段",
    doc_name: "化验单.jpg",
    doc_date: "2026-03-01",
    char_start: 0,
    char_end: 50,
    score: 0.9,
    ...overrides,
  };
}

function makeFact(overrides: Partial<RetrievalFact> = {}): RetrievalFact {
  return {
    id: "f-1",
    document_id: "doc-a",
    member_id: MEMBER_A,
    name: "空腹血糖",
    name_norm: "glucose_fasting",
    value_num: 8.9,
    value_text: null,
    unit: "mmol/L",
    fact_date: "2026-03-01",
    source_quote: "空腹血糖 8.9",
    char_start: 10,
    char_end: 22,
    ...overrides,
  };
}

function makeRetrieval(overrides: Partial<RetrievalResult> = {}): RetrievalResult {
  const facts = overrides.facts ?? [];
  const chunks = overrides.chunks ?? [];
  return {
    member: overrides.member ?? makeMember(),
    facts,
    chunks,
    hasPersonalData: overrides.hasPersonalData ?? (facts.length > 0 || chunks.length > 0),
  };
}

function makeMessage(index: number, role: "user" | "assistant", memberId = MEMBER_A): Message {
  return {
    id: `m-${index}`,
    conversation_id: "conv-1",
    member_id: memberId,
    role,
    content: `历史第${index}条-${role}`,
    citations: [],
    created_at: NOW + index,
  };
}

/** turns 轮 = 2 × turns 条消息（user + assistant 记 1 轮，规格 5.2）。 */
function makeHistory(turns: number): Message[] {
  const messages: Message[] = [];
  for (let turn = 0; turn < turns; turn += 1) {
    messages.push(makeMessage(turn * 2, "user"));
    messages.push(makeMessage(turn * 2 + 1, "assistant"));
  }
  return messages;
}

describe("buildChatPrompt · 身份与边界声明（规格 3.2 第 4 道防线）", () => {
  it("system prompt 声明当前成员身份、资料归属边界与免责约束", () => {
    const member = makeMember();
    const context = buildChatPrompt({
      member,
      retrieval: makeRetrieval({ member, chunks: [makeChunk()] }),
      history: [],
      question: "最近血糖如何",
    });

    const prompt = context.messages[0].content;
    expect(context.messages[0].role).toBe("system");
    expect(prompt).toContain("妈妈");
    expect(prompt).toContain("你正在查阅【妈妈】（女，58岁）的健康档案。");
    expect(prompt).toContain("全部且仅属于这一位成员");
    expect(prompt).toContain("需切换到对方的档案");
    expect(prompt).toContain('<cite id="chunkId"/>');
    expect(prompt).toContain("不得创造未提供的来源");
    expect(prompt).toContain("不替代执业医师诊断");
    expect(prompt).toContain("优先提示立即就医");
    expect(prompt).toContain("回答末尾附简短医疗免责声明");
  });

  it("只产出一条 system message，其余全是历史与当前问题", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval(),
      history: makeHistory(2),
      question: "当前问题",
    });

    expect(context.messages.filter((message) => message.role === "system")).toHaveLength(1);
    expect(context.messages[0].role).toBe("system");
    expect(context.messages).toHaveLength(6); // 1 system + 4 历史 + 1 当前问题
    expect(context.messages.at(-1)).toEqual({ role: "user", content: "当前问题" });
  });

  it("出生日期与性别缺失时降级为稳定占位，不猜也不省略", () => {
    const member = makeMember({ birth_date: null, gender: null });
    const context = buildChatPrompt({ member, retrieval: makeRetrieval({ member }), history: [], question: "问" });

    expect(context.messages[0].content).toContain("你正在查阅【妈妈】（性别未知，年龄未知）的健康档案。");
    expect(context.messages[0].content).not.toContain("NaN");
  });

  it("生日当年尚未到时年龄减一（按固定 +08:00 日历日计算）", () => {
    const member = makeMember({ birth_date: "1968-12-31" });
    const context = buildChatPrompt({ member, retrieval: makeRetrieval({ member }), history: [], question: "问" });

    expect(context.messages[0].content).toContain("（女，57岁）");
  });

  it("出生日期是脏数据（未来日期）时不渲染负年龄", () => {
    const member = makeMember({ birth_date: "2126-05-02" });
    const context = buildChatPrompt({ member, retrieval: makeRetrieval({ member }), history: [], question: "问" });

    expect(context.messages[0].content).toContain("（女，年龄未知）");
    expect(context.messages[0].content).not.toContain("-100");
  });
});

describe("buildChatPrompt · 成员画像注入（规格 5.1 第 1 层）", () => {
  it("注入画像标量与数组字段", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval(),
      history: [],
      question: "问",
    });

    const prompt = context.messages[0].content;
    expect(prompt).toContain("【成员画像】");
    expect(prompt).toContain("- 慢性病：2型糖尿病、高血压");
    expect(prompt).toContain("- 过敏史：青霉素");
    expect(prompt).toContain("- 长期用药：二甲双胍");
    expect(prompt).toContain("162 cm");
    expect(prompt).toContain("58 kg");
    expect(prompt).toContain("A 型");
    expect(prompt).toContain("近期偶发头晕");
  });

  it("空数组与空标量写明「档案中未记录」，不留空白让模型自行想象", () => {
    const member = makeMember({
      chronic_conditions: [],
      allergies: [],
      long_term_meds: [],
      height_cm: null,
      weight_kg: null,
      blood_type: null,
      notes: null,
    });
    const context = buildChatPrompt({ member, retrieval: makeRetrieval({ member }), history: [], question: "问" });

    const prompt = context.messages[0].content;
    expect(prompt).toContain("- 慢性病：档案中未记录");
    expect(prompt).toContain("- 过敏史：档案中未记录");
    expect(prompt).toContain("- 长期用药：档案中未记录");
    expect(prompt).toContain("- 备注：档案中未记录");
  });
});

describe("buildChatPrompt · 模型上下文窗口（规格 5.2）", () => {
  it("UI 历史保持完整，模型只收到最近 10 轮（20 条）+ 当前问题", () => {
    const history = makeHistory(12);
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval(),
      history,
      question: "当前问题",
    });

    expect(history).toHaveLength(24); // 入参未被就地截断：UI 仍显示全部历史
    expect(context.messages.filter((message) => message.role !== "system")).toHaveLength(21);

    const nonSystem = context.messages.slice(1);
    expect(nonSystem[0].content).toBe("历史第4条-user"); // 24 - 20 = 最早 4 条不进模型上下文
    expect(nonSystem[19].content).toBe("历史第23条-assistant");
    expect(nonSystem[20]).toEqual({ role: "user", content: "当前问题" });
    for (const dropped of ["历史第0条", "历史第1条", "历史第2条", "历史第3条"]) {
      expect(context.messages.some((message) => message.content.includes(dropped))).toBe(false);
    }
  });

  it("历史不足 10 轮时全部带上；无历史时只有 system + 当前问题", () => {
    const short = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval(),
      history: makeHistory(3),
      question: "问",
    });
    expect(short.messages.filter((message) => message.role !== "system")).toHaveLength(7);

    const empty = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval(),
      history: [],
      question: "问",
    });
    expect(empty.messages).toHaveLength(2);
    expect(empty.messages[1]).toEqual({ role: "user", content: "问" });
  });

  it("历史消息的 role 与正文原样透传（落库正文已剥离引用标记）", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval(),
      history: [makeMessage(0, "user"), makeMessage(1, "assistant")],
      question: "问",
    });

    expect(context.messages[1]).toEqual({ role: "user", content: "历史第0条-user" });
    expect(context.messages[2]).toEqual({ role: "assistant", content: "历史第1条-assistant" });
  });
});

describe("buildChatPrompt · facts 按指标截断（每指标各取最近 N 条）", () => {
  // retrieve() 返回的 facts 无行数上界，且按 fact_date DESC 跨全部 name_norm 排序。
  // 裸全局 slice 会在多指标趋势问题里静默吃掉某个指标的整段序列，这里逐指标钉住。
  const glucoseDates = [
    "2026-03-20", "2026-03-18", "2026-03-16", "2026-03-14", "2026-03-12", "2026-03-10", "2026-03-08",
    "2026-03-06", "2026-03-04", "2026-03-02", "2026-02-28", "2026-02-26", "2026-02-24", "2026-02-22",
  ];
  const uricDates = ["2026-03-19", "2026-03-13", "2026-02-25"];

  function multiMetricFacts(): RetrievalFact[] {
    const glucose = glucoseDates.map((date, index) =>
      makeFact({
        id: `g-${index}`,
        name: "空腹血糖",
        name_norm: "glucose_fasting",
        unit: "mmol/L",
        value_num: Number((9 - index * 0.1).toFixed(1)),
        fact_date: date,
        source_quote: `空腹血糖 ${date}`,
        char_start: null,
        char_end: null,
      }),
    );
    const uric = uricDates.map((date, index) =>
      makeFact({
        id: `u-${index}`,
        name: "尿酸",
        name_norm: "uric_acid",
        unit: "μmol/L",
        value_num: 480 - index,
        fact_date: date,
        source_quote: `尿酸 ${date}`,
        char_start: null,
        char_end: null,
      }),
    );
    // 模拟 retrieve() 的跨指标 fact_date DESC 排序：两个指标在数组里交错出现
    return [...glucose, ...uric].sort((a, b) => (a.fact_date < b.fact_date ? 1 : a.fact_date > b.fact_date ? -1 : 0));
  }

  it("14 条血糖被截到最近 10 条，3 条尿酸一条不少（两条趋势序列都存活）", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ facts: multiMetricFacts() }),
      history: [],
      question: "最近血糖和尿酸变化",
    });

    const prompt = context.messages[0].content;
    const lines = prompt.split("\n");
    expect(lines.filter((line) => line.includes("mmol/L"))).toHaveLength(10);
    expect(lines.filter((line) => line.includes("μmol/L"))).toHaveLength(3);
    for (const kept of glucoseDates.slice(0, 10)) expect(prompt).toContain(kept);
    for (const dropped of glucoseDates.slice(10)) expect(prompt).not.toContain(dropped);
    for (const kept of uricDates) expect(prompt).toContain(kept);
    expect(prompt).toContain("空腹血糖（glucose_fasting）");
    expect(prompt).toContain("尿酸（uric_acid）");
  });

  it("同一指标日期乱序进来时，仍注入最近 10 条（不依赖调用方的 ORDER BY）", () => {
    // 顺序被打乱：若截断依赖入参已按 fact_date 倒序，最近的条目就会被静默丢掉。
    const shuffled = [4, 11, 0, 7, 13, 2, 9, 5, 12, 1, 8, 3, 10, 6].map((position) =>
      makeFact({
        id: `s-${position}`,
        name: "空腹血糖",
        name_norm: "glucose_fasting",
        unit: "mmol/L",
        value_num: Number((9 - position * 0.1).toFixed(1)),
        fact_date: glucoseDates[position],
        source_quote: `空腹血糖 ${glucoseDates[position]}`,
        char_start: null,
        char_end: null,
      }),
    );

    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ facts: shuffled }),
      history: [],
      question: "最近血糖变化",
    });

    const prompt = context.messages[0].content;
    expect(prompt.split("\n").filter((line) => line.includes("mmol/L"))).toHaveLength(10);
    for (const kept of glucoseDates.slice(0, 10)) expect(prompt).toContain(kept);
    for (const dropped of glucoseDates.slice(10)) expect(prompt).not.toContain(dropped);
  });

  it("name_norm 为空的指标各自成组，不会挤进同一个 null 组互相截断", () => {
    const facts = [
      ...Array.from({ length: 12 }, (_value, index) =>
        makeFact({
          id: `x-${index}`,
          name: "自定义指标X",
          name_norm: null,
          unit: "U/L",
          value_num: 100 - index,
          fact_date: `2026-03-${String(20 - index).padStart(2, "0")}`,
          source_quote: `X ${index}`,
          char_start: null,
          char_end: null,
        }),
      ),
      makeFact({
        id: "y-0",
        name: "自定义指标Y",
        name_norm: null,
        unit: "g/L",
        value_num: 42,
        fact_date: "2026-01-01",
        source_quote: "Y 0",
        char_start: null,
        char_end: null,
      }),
    ];

    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ facts }),
      history: [],
      question: "最近变化",
    });

    const lines = context.messages[0].content.split("\n");
    expect(lines.filter((line) => line.includes("U/L"))).toHaveLength(10);
    expect(lines.filter((line) => line.includes("g/L"))).toHaveLength(1);
  });
});

describe("buildChatPrompt · 引用来源映射（规格 5.3）", () => {
  it("每个命中片段一条来源，键为 chunk_id，citation 字段齐全且过 citationSchema", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({
        chunks: [
          makeChunk(),
          makeChunk({
            chunk_id: "doc-b:3",
            document_id: "doc-b",
            doc_name: "门诊记录.pdf",
            doc_date: null,
            text: "门诊记录正文",
            char_start: 120,
            char_end: 180,
            score: 0.5,
          }),
        ],
      }),
      history: [],
      question: "问",
    });

    expect([...context.sources.keys()]).toEqual(["doc-a:0", "doc-b:3"]);
    expect(context.sources.get("doc-a:0")).toEqual({
      citation: {
        doc_id: "doc-a",
        chunk_id: "doc-a:0",
        doc_name: "化验单.jpg",
        doc_date: "2026-03-01",
        quote: "检验报告正文片段",
        char_start: 0,
        char_end: 50,
      },
      member_id: MEMBER_A,
      document_id: "doc-a",
      chunk_id: "doc-a:0",
    });

    const nullDated = context.sources.get("doc-b:3");
    expect(nullDated?.citation.doc_date).toBeNull();
    // doc_date / char_* 必须写 null 而非省略字段：读取侧是全有全无校验
    expect(Object.keys(nullDated?.citation ?? {}).sort()).toEqual([
      "char_end", "char_start", "chunk_id", "doc_date", "doc_id", "doc_name", "quote",
    ]);
    for (const entry of context.sources.values()) {
      expect(citationSchema.parse(entry.citation)).toEqual(entry.citation);
    }
  });

  it("prompt 公布每个片段的可引用 id、文件名与日期占位", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({
        chunks: [
          makeChunk(),
          makeChunk({
            chunk_id: "doc-b:3",
            document_id: "doc-b",
            doc_name: "门诊记录.pdf",
            doc_date: null,
            text: "门诊记录正文",
          }),
        ],
      }),
      history: [],
      question: "问",
    });

    const prompt = context.messages[0].content;
    expect(prompt).toContain("[doc-a:0] 化验单.jpg · 2026-03-01");
    expect(prompt).toContain("[doc-b:3] 门诊记录.pdf · 日期未知");
    expect(prompt).toContain("检验报告正文片段");
    expect(prompt).toContain("门诊记录正文");
  });

  it("fact 落在命中片段偏移区间内才带可引用标记，映射不到的只作上下文", () => {
    const facts = [
      makeFact({ id: "inside", value_num: 8.9, char_start: 10, char_end: 22, source_quote: "命中区间内" }),
      makeFact({
        id: "outside",
        value_num: 7.1,
        char_start: 900,
        char_end: 920,
        fact_date: "2026-02-01",
        source_quote: "偏移在片段之外",
      }),
      makeFact({
        id: "other-doc",
        document_id: "doc-z",
        value_num: 6.2,
        char_start: 10,
        char_end: 22,
        fact_date: "2026-01-01",
        source_quote: "另一份文档",
      }),
      makeFact({
        id: "null-offset",
        value_num: 5.3,
        char_start: null,
        char_end: null,
        fact_date: "2025-12-01",
        source_quote: "无偏移",
      }),
    ];
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ facts, chunks: [makeChunk({ char_start: 0, char_end: 50 })] }),
      history: [],
      question: "最近血糖变化",
    });

    const lines = context.messages[0].content.split("\n");
    // 不能写成 `?? ""`：那样「这行根本没被注入」与「这行没有引用标记」就不可区分，
    // 下面三条 not.toContain 会在空串上恒成立（fact 行整体消失的变异因此静默存活）。
    const lineWith = (needle: string): string => {
      const line = lines.find((item) => item.includes(needle));
      expect(line, `prompt 里应存在包含「${needle}」的 fact 行`).toBeDefined();
      return line as string;
    };
    expect(lineWith("命中区间内")).toContain("[doc-a:0]");
    expect(lineWith("偏移在片段之外")).not.toContain("[doc-a:0]");
    expect(lineWith("另一份文档")).not.toContain("[");
    expect(lineWith("无偏移")).not.toContain("[");
    // fact 自身不产生来源条目：可引用集合只由检索命中的片段决定
    expect([...context.sources.keys()]).toEqual(["doc-a:0"]);
  });

  it("正文为空的片段构不成合法引用：不进来源集合，也不在 prompt 里公布 id", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ chunks: [makeChunk(), makeChunk({ chunk_id: "doc-a:9", text: "" })] }),
      history: [],
      question: "问",
    });

    expect([...context.sources.keys()]).toEqual(["doc-a:0"]);
    expect(context.messages[0].content).not.toContain("doc-a:9");
  });
});

describe("buildChatPrompt · 无个人资料声明（规格 5.1）", () => {
  it("hasPersonalData 为 false 时说明「未检索到」，不暗示成员没有资料或没有疾病", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ facts: [], chunks: [], hasPersonalData: false }),
      history: [],
      question: "我该注意什么",
    });

    const prompt = context.messages[0].content;
    expect(context.hasPersonalData).toBe(false);
    expect(context.sources.size).toBe(0);
    expect(prompt).toContain("未检索到");
    expect(prompt).toContain("未参考个人档案");
    // 「有文档但全部 failed/pending」时 hasPersonalData 也为 false，故不得出现绝对化措辞
    expect(prompt).not.toContain("该成员没有");
    expect(prompt).not.toContain("没有疾病");
    expect(prompt).not.toContain("暂无");
    // 成员身份与画像不因无资料而消失（隔离约束不变）
    expect(prompt).toContain("你正在查阅【妈妈】");
    expect(prompt).toContain("【成员画像】");
  });

  it("零可引用来源时 prompt 完全不出现 cite 语法，模型无从照抄出空标记", () => {
    // 线上实测（验收第 2 轮）：零资料轮次里 prompt 一边教 <cite id="chunkId"/> 语法、
    // 一边要求「不要输出 <cite> 标记」，模型照抄字面标签产出 <cite id=""/> 或
    // <cite>（无来源）</cite>。前者曾让整条回答不落库，后者原样落库并在下轮回灌强化。
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ facts: [], chunks: [], hasPersonalData: false }),
      history: [],
      question: "我该注意什么",
    });

    expect(context.sources.size).toBe(0);
    expect(context.messages[0].content).not.toMatch(/<cite/i);
  });

  it("有可引用来源时仍必须公布 cite 语法（放行不得削弱正常引用能力）", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ chunks: [makeChunk()] }),
      history: [],
      question: "问",
    });

    expect(context.sources.size).toBeGreaterThan(0);
    expect(context.messages[0].content).toContain('<cite id="chunkId"/>');
  });

  it("检索到资料时不出现无资料声明", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ chunks: [makeChunk()] }),
      history: [],
      question: "问",
    });

    expect(context.hasPersonalData).toBe(true);
    expect(context.messages[0].content).not.toContain("未检索到");
  });

  it("命中片段全部构不成合法引用时也走无资料声明（不让模型以为看过档案）", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ chunks: [makeChunk({ text: "" })], hasPersonalData: true }),
      history: [],
      question: "问",
    });

    expect(context.sources.size).toBe(0);
    expect(context.hasPersonalData).toBe(false);
    expect(context.messages[0].content).toContain("未检索到");
  });
});

describe("buildChatPrompt · 跨成员一律 fail closed", () => {
  const member = makeMember();
  const cases: Array<[string, () => unknown]> = [
    [
      "retrieval.member 与入参成员不一致",
      () =>
        buildChatPrompt({
          member,
          retrieval: makeRetrieval({ member: makeMember({ id: MEMBER_B }) }),
          history: [],
          question: "问",
        }),
    ],
    [
      "命中片段归属另一成员",
      () =>
        buildChatPrompt({
          member,
          retrieval: makeRetrieval({ chunks: [makeChunk({ member_id: MEMBER_B })] }),
          history: [],
          question: "问",
        }),
    ],
    [
      "fact 归属另一成员",
      () =>
        buildChatPrompt({
          member,
          retrieval: makeRetrieval({ facts: [makeFact({ member_id: MEMBER_B })] }),
          history: [],
          question: "问",
        }),
    ],
    [
      "窗口之外的历史消息归属另一成员",
      () =>
        buildChatPrompt({
          member,
          retrieval: makeRetrieval(),
          history: [makeMessage(0, "user", MEMBER_B), ...makeHistory(12).slice(1)],
          question: "问",
        }),
    ],
  ];

  it.each(cases)("%s → 抛 CrossMemberLeakError，不静默过滤", (_name, run) => {
    expect(run).toThrow(CrossMemberLeakError);
    expect(run).toThrow("CROSS_MEMBER_LEAK");
  });
});

describe("historicalSourcesSection", () => {
  it("空数组返回 null（调用方据此不渲染该小节）", () => {
    expect(historicalSourcesSection([])).toBeNull();
  });

  it("非空时每块带 [chunkId] 头与全文，与资料片段同构", () => {
    const section = historicalSourcesSection([makeChunk()]) as string;
    expect(section).toContain("此前");
    expect(section).toContain("[doc-a:0]");
    expect(section).toContain("化验单.jpg");
    expect(section).toContain("2026-03-01");
    expect(section).toContain("检验报告正文片段"); // makeChunk 的默认 text
  });

  it("多块之间空行分隔，标题紧跟第一块", () => {
    const section = historicalSourcesSection([
      makeChunk(),
      makeChunk({ chunk_id: "doc-a:1", text: "第二块" }),
    ]) as string;
    // 按 `header\nblock\n\nblock` 的版式：标题与第一块之间是单个 \n（标题紧跟第一块），
    // 只有块与块之间是空行 ⇒ 按 "\n\n" 切分得到 2 段（brief 原文写 3 段，与实际版式不符，
    // 已按实现修正为精确值 2）。用精确值而非 >=1：后者在只有 1 块时也成立，是恒真断言。
    expect(section.split("\n\n")).toHaveLength(2);
    expect(section.split("\n")[0]).toContain("此前");
    // 单独钉住「标题与第一块粘连」这个变异：第一个 \n\n 段落的前两行必须分别是
    // header 原文与第一个块的抬头行。${header}\n${blocks.join(...)} 丢掉那个 \n 时，
    // header 与块抬头会并成同一行 ⇒ 首行不再等于 header、总行数从 3 掉到 2，两个判据都转红。
    // 刻意用整行相等而非 contains：粘连时块抬头并进了首行，[1] 变成正文行，
    // 对 [1] 做 toContain("[doc-a:0]") 会逃逸（控制器实测该变异全绿）。
    const firstParagraphLines = section.split("\n\n")[0].split("\n");
    expect(firstParagraphLines).toHaveLength(3);
    expect(firstParagraphLines[0]).toContain("此前引用的资料");
    expect(firstParagraphLines[1]).toContain("[doc-a:0]");
  });

  it("doc_date 为 null 时用「日期未知」占位，不渲染 null", () => {
    const section = historicalSourcesSection([makeChunk({ doc_date: null })]) as string;
    expect(section).toContain("日期未知");
    // 只针对块抬头行断言，不对整个 section 做 not.toContain("null")
    // （后者太脆：doc_name/text 里出现 null 字样就会误红）。
    // split("\n")[1] 才是块抬头行（[0] 是 header 行，不含 doc_date）；
    // 断言必须落在真正渲染 doc_date 的那一行上，否则丢掉 ?? UNKNOWN_DOC_DATE 也恒真。
    expect(section.split("\n")[1]).not.toContain("null");
  });
});

describe("sourceContinuityRules", () => {
  it("明确历史来源仍然有效、不得因本轮未命中就推翻", () => {
    const rules = sourceContinuityRules();
    expect(rules).toContain("此前");
    expect(rules).toContain("有效");
  });

  it("要求追问缺失细节时说明需回看原始报告，而非断言不存在", () => {
    const rules = sourceContinuityRules();
    expect(rules).toContain("原始报告");
    expect(rules).toContain("不存在");
  });
});

describe("buildChatPrompt · 历史来源注入（会话来源记忆）", () => {
  it("历史来源并入引用白名单，模型可合法引用它", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval(),
      history: [],
      question: "我心律正常吗",
      historicalSources: [makeChunk({ chunk_id: "doc-a:3", text: "窦性心律不齐" })],
    });

    expect(context.sources.has("doc-a:3")).toBe(true);
    const system = context.messages[0].content;
    expect(system).toContain("此前引用的资料");
    expect(system).toContain("窦性心律不齐");
  });

  it("本轮命中与历史来源重叠时只展示一次，且本轮版本优先", () => {
    // 同一个 chunk_id：本轮命中文本 vs 历史来源文本不同（模拟 reparse 后变化）
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ chunks: [makeChunk({ chunk_id: "doc-a:0", text: "本轮最新文本" })] }),
      history: [],
      question: "问",
      historicalSources: [makeChunk({ chunk_id: "doc-a:0", text: "旧快照文本" })],
    });

    const system = context.messages[0].content;
    expect(system).toContain("本轮最新文本");
    expect(system).not.toContain("旧快照文本");
    // 只出现一次（不在两个 section 里重复）
    expect(system.split("[doc-a:0]").length - 1).toBe(1);
  });

  it("本轮检索为空但有有效历史来源时，不走无资料声明", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ chunks: [], hasPersonalData: false }),
      history: [],
      question: "我心律正常吗",
      historicalSources: [makeChunk({ chunk_id: "doc-a:3", text: "窦性心律不齐" })],
    });

    expect(context.hasPersonalData).toBe(true);
    const system = context.messages[0].content;
    // 正向钉住「没走无资料分支」+「走了有资料分支」，否则上面的 not.toContain 会真空通过
    expect(system).not.toContain("本次尚未检索到该成员的个人健康资料");
    expect(system).toContain("此前引用的资料");
    // 有可引用来源 ⇒ 公布 cite 语法（零来源两层防御不被破坏）
    expect(system).toContain("<cite");
  });

  it("本轮与历史来源都为空时仍走零来源两层防御（不出现 <cite 字样）", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ chunks: [], facts: [], hasPersonalData: false }),
      history: [],
      question: "你好",
    });

    expect(context.hasPersonalData).toBe(false);
    const system = context.messages[0].content;
    expect(system).not.toContain("<cite");
    // 正向钉住「确实走了无资料分支」：否则 not.toContain 可能因别的原因真空通过
    expect(system).toContain("本次尚未检索到该成员的个人健康资料");
  });

  it("无 historicalSources 入参时行为与改动前完全一致（向后兼容）", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ chunks: [makeChunk()] }),
      history: [],
      question: "问",
    });

    expect(context.messages[0].content).not.toContain("此前引用的资料");
    expect(context.sources.has("doc-a:0")).toBe(true);
  });

  it("历史来源为空数组时不渲染该 section", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ chunks: [makeChunk()] }),
      history: [],
      question: "问",
      historicalSources: [],
    });

    expect(context.messages[0].content).not.toContain("此前引用的资料");
  });
});
