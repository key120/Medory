import { defineWorkersConfig, readD1Migrations } from "@cloudflare/vitest-pool-workers/config";

const migrations = await readD1Migrations("./migrations");

export default defineWorkersConfig({
  test: {
    poolOptions: {
      workers: {
        wrangler: { configPath: "./wrangler.toml" },
        miniflare: {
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
