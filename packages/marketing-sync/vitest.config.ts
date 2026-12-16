import { configDefaults, defineConfig } from "vitest/config";

/**
 * The CLI tests run the built command and local databases end to end. On
 * their own they finish well inside Vitest's 5 s default, but under
 * `pr:verify`, where `psf affected` runs many packages' tests at once, some
 * reached 5.4 to 5.7 s and failed admission for unrelated PRs (#2689). The
 * timeout gives that contention room; it does not hide a hung test.
 */
const CONTENDED_TEST_TIMEOUT_MS = 30_000;

export default defineConfig({
  test: {
    // deploy/ is its own workspace package and runs its own tests.
    exclude: [...configDefaults.exclude, "deploy/**"],
    hookTimeout: CONTENDED_TEST_TIMEOUT_MS,
    testTimeout: CONTENDED_TEST_TIMEOUT_MS,
  },
});
