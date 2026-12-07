import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": import.meta.dirname } },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Reason: the database tests share one Postgres and rewrite each other's posts.
    fileParallelism: false,
    env: { APP_KEY_FILE: "tests/fixtures/app_key" },
  },
});
