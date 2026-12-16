import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    env: {
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://pixforge:test@127.0.0.1:5432/pixforge_test",
      REDIS_URL: "redis://:test@127.0.0.1:6379",
      WEBHOOK_SECRET_MASTER_KEY:
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      PORT: "3333",
      HOST: "127.0.0.1",
      WEB_ORIGIN: "http://localhost:3000",
    },
  },
});
