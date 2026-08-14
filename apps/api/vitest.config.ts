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
          bindings: {
            TEST_MIGRATIONS: migrations,
            JWT_SECRET: "test-secret-please-change",
          },
        },
      },
    },
  },
});
