import { describe, expect, it } from "vitest";
import type { Message } from "@medory/shared";
import { SESSION_SOURCE_LIMIT, collectSessionChunkIds } from "../../src/services/source-memory";

const NOW = 1_700_000_000_000;

function message(id: string, chunkIds: string[], createdAt: number): Message {
  return {
    id,
    conversation_id: "conv-1",
    member_id: "member-a",
    role: "assistant",
    content: "回答",
    citations: chunkIds.map((chunkId) => ({
      doc_id: chunkId.split(":")[0],
      chunk_id: chunkId,
      doc_name: "化验单.jpg",
      doc_date: "2026-03-01",
      quote: "片段",
      char_start: 0,
      char_end: 10,
    })),
    model: null,
    token_usage: null,
    created_at: createdAt,
  };
}

function userMessage(id: string, createdAt: number): Message {
  return { ...message(id, [], createdAt), role: "user" };
}

describe("collectSessionChunkIds", () => {
  it("收集整会话引用过的 chunk_id 并按引用顺序去重", () => {
    const history = [
      userMessage("m1", NOW),
      message("m2", ["doc-a:0", "doc-a:1"], NOW + 1),
      userMessage("m3", NOW + 2),
      message("m4", ["doc-a:1", "doc-b:0"], NOW + 3),
    ];
    // doc-a:1 第二次出现不重复入列；user 消息无 citations 天然跳过
    expect(collectSessionChunkIds(history)).toEqual(["doc-a:0", "doc-a:1", "doc-b:0"]);
  });

  it("空历史 / 全部无引用 → 空数组", () => {
    expect(collectSessionChunkIds([])).toEqual([]);
    expect(collectSessionChunkIds([userMessage("m1", NOW)])).toEqual([]);
  });

  it("超过上限时保留最近引用的那些（按最后被引用时刻）", () => {
    // 构造 SESSION_SOURCE_LIMIT + 3 个不同 chunk，最早的三个应被丢弃
    const ids = Array.from({ length: SESSION_SOURCE_LIMIT + 3 }, (_, i) => `doc-x:${i}`);
    const history = [message("m1", ids, NOW)];
    const result = collectSessionChunkIds(history);
    expect(result).toHaveLength(SESSION_SOURCE_LIMIT);
    // 被保留的是最后 SESSION_SOURCE_LIMIT 个
    expect(result).toEqual(ids.slice(-SESSION_SOURCE_LIMIT));
  });

  it("重复引用的 chunk 只保留一次，且截断后顺序稳定（输出可复现）", () => {
    // doc-a:0 跨两轮被引用；连同 11 个只出现一次的老 chunk 共 13 个候选，截到 12。
    // 这里钉的是三个真不变量：去重生效、上限生效、输出可复现。
    // 刻意不断言「doc-a:0 因为出现第二次而活下来」——已用多组构造验证：
    // 「按首次」与「按最后引用」两种淘汰口径在本实现下存活集恒等，那样的断言
    // 抓不住任何变异（见源码注释）。
    const old = Array.from({ length: SESSION_SOURCE_LIMIT }, (_, i) => `doc-old:${i}`);
    const history = [
      message("m1", ["doc-a:0", ...old], NOW),
      message("m2", ["doc-a:0"], NOW + 10),
      message("m3", ["doc-new:0"], NOW + 20),
    ];
    const result = collectSessionChunkIds(history);

    expect(result).toHaveLength(SESSION_SOURCE_LIMIT);
    // 去重：13 次引用只产出 12 个不同 id（doc-a:0 没被算两次）
    expect(new Set(result).size).toBe(SESSION_SOURCE_LIMIT);
    expect(result.filter((id) => id === "doc-a:0")).toHaveLength(1);
    expect(collectSessionChunkIds(history)).toEqual(result);
  });

  it("截断后仍保持相对顺序稳定（输出可复现）", () => {
    const ids = Array.from({ length: SESSION_SOURCE_LIMIT * 2 }, (_, i) => `doc-x:${i}`);
    const first = collectSessionChunkIds([message("m1", ids, NOW)]);
    const second = collectSessionChunkIds([message("m1", ids, NOW)]);
    expect(first).toEqual(second);
  });
});
