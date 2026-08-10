import type { UserPublic } from "@medory/shared";

/** Worker 运行时绑定。业务代码只通过 Env 访问基础设施。 */
export interface Env {
  DB: D1Database;
  JWT_SECRET: string;
}

/** Hono context 变量：由中间件写入，下游只读取。 */
export interface AppVariables {
  userId: string;      // requireAuth 写入（来自 JWT sub）
  user: UserPublic;    // requireAuth 写入
  memberId: string;    // requireMemberAccess 写入（禁止从 body/query 取）
}

/** 全项目统一的 Hono 泛型参数 */
export type AppEnv = { Bindings: Env; Variables: AppVariables };
