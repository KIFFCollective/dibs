import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: { ignorePatterns: ["LICENSE.md", "AGENTS.md", "docs/DESIGN.md"] },
  // `vp check` type-checks .ts files only when both options are on.
  lint: { options: { typeAware: true, typeCheck: true } },
  test: { include: ["test/**/*.test.ts"] },
});
