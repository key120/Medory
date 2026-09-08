import { describe, expect, it } from "vitest";
import { stripCiteMarkers } from "./citeMarkers";

describe("stripCiteMarkers", () => {
  it("剥离完整标记，两侧空白与换行原样保留（与后端替换语义逐字符一致）", () => {
    expect(stripCiteMarkers('医保账户支出： 53.00 元 <cite id="c3723d23-f3df-42cb-a0e3-447650e4a93c:0"/>')).toBe(
      "医保账户支出： 53.00 元 "
    );
    // 换行不动：定稿正文落地时不会因空白差异重排
    expect(stripCiteMarkers('- 甲\n<cite id="a:0"/>\n- 乙')).toBe("- 甲\n\n- 乙");
  });

  it("同一段里的多个标记全部剥离", () => {
    const text = '总额 188.40 元 <cite id="1ae8f814:2"/>，现金 0.00 元 <cite id="1ae8f814:2"/>';
    expect(stripCiteMarkers(text)).toBe("总额 188.40 元 ，现金 0.00 元 ");
  });

  it("不带 id 的成对标签也剥离（这种形态会真的落库，历史消息同样不该露出标签）", () => {
    // 后端的近似标记探针要求出现 `id=` 才拒绝 ⇒ 这一形态既不被剥离也不被拦下
    expect(stripCiteMarkers("依据通用医学知识 <cite>（无来源）</cite>")).toBe("依据通用医学知识 （无来源）");
  });

  it("流式：尾部的半个标记逐字符都不外泄", () => {
    for (const tail of ["<", "<c", "<ci", "<cit", "<cite", "<cite ", '<cite id="c37']) {
      expect(stripCiteMarkers(`血糖 6.1 ${tail}`, { streaming: true })).toBe("血糖 6.1 ");
    }
  });

  it("流式：已闭合的标记与尾部半个标记同时存在时都剥离", () => {
    expect(stripCiteMarkers('总额 188.40 元 <cite id="a:2"/>，现金 0.00 元 <cite id=', { streaming: true })).toBe(
      "总额 188.40 元 ，现金 0.00 元 "
    );
  });

  it("尾部剥离只认 `<cite` 的前缀，正文里其他标签样文本一概不动", () => {
    for (const text of ["<citation", "看图 <img", "加粗 <b", "范围 <=", "比较 < 6.1"]) {
      expect(stripCiteMarkers(text, { streaming: true })).toBe(text);
    }
  });

  it("非流式绝不剥尾部：定稿正文末尾的小于号必须原样保留", () => {
    expect(stripCiteMarkers("空腹血糖 <")).toBe("空腹血糖 <");
    // 同一串在流式草稿里才藏一帧（下一块带来数字后立刻恢复）
    expect(stripCiteMarkers("空腹血糖 <", { streaming: true })).toBe("空腹血糖 ");
    expect(stripCiteMarkers("空腹血糖 <6.1", { streaming: true })).toBe("空腹血糖 <6.1");
  });

  it("无标记的正文与空串原样返回（幂等：已剥离过的服务端正文再过一遍不变）", () => {
    expect(stripCiteMarkers("空腹 6.1 mmol/L")).toBe("空腹 6.1 mmol/L");
    expect(stripCiteMarkers("")).toBe("");
    expect(stripCiteMarkers("", { streaming: true })).toBe("");
  });

  it("连续调用不受全局正则 lastIndex 影响（同一串两次结果相同）", () => {
    const text = '甲 <cite id="a:0"/> 乙 <cite id="b:1"/>';
    expect(stripCiteMarkers(text)).toBe(stripCiteMarkers(text));
    expect(stripCiteMarkers(text)).toBe("甲  乙 ");
  });
});
