import { defineConfig } from "vitest/config";
import { loadEnv } from "vite";
import { fileURLToPath } from "node:url";

export default defineConfig(({ mode }) => ({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.ts", "tests/integration/**/*.test.ts"],
    // Load .env / .env.local (all keys, not only VITE_*) for the integration tests.
    // SMS is off in the app by default; the tests still cover the SMS path, so it is on here.
    env: { ...loadEnv(mode, process.cwd(), ""), SMS_ENABLED: "1" },
    testTimeout: 30_000,
  },
}));
