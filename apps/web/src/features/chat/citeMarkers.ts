/**
 * 展示层的 cite 标记剥离。**只管显示，绝不据此构造引用**——引用永远只来自
 * `message.citations`（服务端已校验 chunk 归属），这条纪律不因本模块存在而松动。
 *
 * 为什么需要它：后端是**原样转发 token** 的（`routes/chat.ts` 的 ④ 流式转发），
 * 直到流结束才用 `parseCitationMarkers` 把标记从落库正文里剥掉、把出处搬进
 * `citations`。于是流式期间用户会看到满屏 `<cite id="c3723d23-…:0"/>`，几秒后
 * 才随失效重取变干净。标记是给模型与后端用的协议，对用户毫无意义——展示层直接
 * 抹掉它，回答从第一个字起就是干净的。
 *
 * 也顺带兜住一类会**落库**的残留：后端的近似标记探针要求出现 `id=` 才拒绝
 * （`CITE_LOOKALIKE_PATTERN`），所以 `<cite>（无来源）</cite>` 这种不带 id 的形态
 * 既不被精确正则剥离、也不被探针拦下，会原样进 `messages.content`。那种历史消息
 * 重新加载时同样不该把标签摊给用户看。
 */

/**
 * 已闭合的标记：`<cite id="x"/>`、`<cite id='x'>`、`</cite>` 全收。
 * 比后端的精确正则宽松是有意的——展示层的目标是"用户看不到 cite 语法"，
 * 而合法性判定（未知 id、近似形态一律 fail closed）是后端的职责，不在这里重复。
 * 每次调用新建实例：带 g 的正则 `lastIndex` 是可变状态，共享实例会互相影响。
 */
function closedCiteTagPattern(): RegExp {
  return /<\/?cite\b[^>]*>/gi;
}

/**
 * 尾部还没闭合的半个标记：`<`、`<c`、`<ci`、`<cit`、`<cite`、`<cite id="c37`。
 * token 是逐块到达的，一个标记会被切在任意位置 ⇒ 不处理尾部就会看到标记"长出来"
 * 再消失。只认 `<cite` 的**前缀**，所以 `<citation`、`<img`、`<b` 都不受影响。
 *
 * 代价是正文里"孤零零的尾部 `<`"会被藏一帧（如"空腹血糖 <"，下一块带来 `6.1`
 * 后立刻恢复成"空腹血糖 <6.1"）。反过来不藏就得让 `<cite` 的第一个字符先露出来，
 * 两者都是一帧的事；藏 `<` 的那一侧永远不会泄漏标记语法，所以选它。
 * 这也是本函数只在流式草稿上开启 `streaming` 的原因——已定稿的正文不该被截尾。
 */
const TRAILING_PARTIAL_CITE = /<(?:c(?:i(?:t(?:e(?:\b[^>]*)?)?)?)?)?$/i;

/**
 * @param streaming 文本是否为「可能截在标记中间」的本地流式草稿。仅此时剥离尾部
 * 的半个标记；对服务端已定稿的正文必须为 false，否则正文末尾合法的 `<` 会被吃掉。
 */
export function stripCiteMarkers(text: string, options?: { streaming?: boolean }): string {
  // 只删标记本身、两侧空白与换行原样保留，与后端 parseCitationMarkers 的替换语义
  // 逐字符一致 ⇒ 服务端真值落地时正文不会因空白差异重排。
  const closed = text.replace(closedCiteTagPattern(), "");
  return options?.streaming ? closed.replace(TRAILING_PARTIAL_CITE, "") : closed;
}
