/** Worker 运行时绑定。业务代码只通过 Env 访问基础设施。 */
export interface Env {
  DB: D1Database;
}
