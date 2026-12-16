import { defineConfig } from "vitest/config";

// The tokenizer loads its tables, and MongoDB builds the indexes of a fresh
// database, in seconds rather than milliseconds on a busy machine.
const SLOW_SETUP_MS = 30_000;

export default defineConfig({
  test: { testTimeout: SLOW_SETUP_MS, hookTimeout: SLOW_SETUP_MS },
});
