import { defineConfig } from "vitest/config";

// Offline accuracy harness — not part of `test:run` (it takes minutes).
export default defineConfig({
  test: {
    include: ["harness/**/*.eval.ts"],
    testTimeout: 3_600_000,
  },
});
