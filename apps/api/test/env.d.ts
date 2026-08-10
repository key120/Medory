// 为 `cloudflare:test` 虚拟模块补全类型（vitest-pool-workers 约定）。
// 将 ProvidedEnv 对齐到 Worker 的 Env，并声明 vitest.config.ts 注入的 TEST_MIGRATIONS 绑定。
import type { D1Migration } from "cloudflare:test";
import type { Env } from "../src/types";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {
    TEST_MIGRATIONS: D1Migration[];
  }
}
