// Match this package's CommonJS mode in both Vite config loaders.
const path: typeof import("node:path") = require("node:path");

module.exports = {
  resolve: {
    alias: {
      // See src/test/vortex-api.stub.ts — real resolution is intercepted by
      // Vortex at runtime; tests always override this via vi.mock(...).
      "@nexusmods/vortex-api": path.resolve(__dirname, "src/test/vortex-api.stub.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
    },
  },
} satisfies import("vitest/config").ViteUserConfigExport;
