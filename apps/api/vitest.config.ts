import { defineWorkersConfig, readD1Migrations } from "@cloudflare/vitest-pool-workers/config";

const migrations = await readD1Migrations("./migrations");

export default defineWorkersConfig({
  test: {
    poolOptions: {
      workers: {
        main: "./src/index.ts",
        miniflare: {
          compatibilityDate: "2026-01-01",
          compatibilityFlags: ["nodejs_compat"],
          d1Databases: { DB: ":memory:" },
          // R2 可本地模拟：put/get/head/list/delete 全部可用
          r2Buckets: { BUCKET: "medory-files" },
          // Task 3 只有 producer；Task 9 实现 queue handler 后再加 queueConsumers，
          // 否则 smoke send 会立刻投递给尚不存在的 handler。
          // 用对象形式 { queueName } 而非字符串简写：装机的 miniflare@3.20240909.1
          // 在 getQueueProducers 里对字符串简写做了 `{ workerName, ...opts }` 展开，
          // 会把字符串按字符散开、丢失 queueName，导致 broker 的 Zod 校验崩溃。
          queueProducers: { PARSE_QUEUE: { queueName: "medory-parse" } },
          bindings: {
            TEST_MIGRATIONS: migrations,
            JWT_SECRET: "test-secret-please-change",
            // 使 SSE 的 once=1 单次快照生效（生产为 "production"，该开关无效）
            ENVIRONMENT: "test",
            // presign 用的假凭证：签名是纯 WebCrypto，离线可算
            R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
            R2_BUCKET_NAME: "medory-files",
            R2_ACCESS_KEY_ID: "test-access-key-id",
            R2_SECRET_ACCESS_KEY: "test-secret-access-key",
            // 模型层占位：单测一律注入 fake provider，绝不用这些值发请求
            CHAT_GATEWAY_BASE_URL: "https://gateway.example.invalid/v1/test/medory/compat",
            VISION_GATEWAY_BASE_URL: "https://gateway.example.invalid/v1/test/medory/compat",
            EMBED_GATEWAY_BASE_URL: "https://gateway.example.invalid/v1/test/medory/compat",
            AI_GATEWAY_ID: "medory",
            CHAT_MODEL: "test-provider/test-chat-model",
            VISION_MODEL: "test-provider/test-vision-model",
            EMBED_MODEL: "test-embed-model",
            LLM_API_KEY: "test-llm-api-key",
          },
        },
      },
    },
  },
});
