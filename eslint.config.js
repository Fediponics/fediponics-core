import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

// The `seam/use-alias-for-overridden` rule guards the build-time seam in the
// upstream monorepo, where a src/core/client module that has a src/saas/client
// twin must be imported via `saas_else_core/*`. This OSS mirror has no src/saas
// layer, so the rule can never fire here — but the synced core source still
// carries inline `eslint-disable seam/use-alias-for-overridden` directives, and
// ESLint errors on a disable directive for an unregistered rule. We register the
// rule (kept in sync with the monorepo's definition) so those directives resolve;
// with no SaaS twin dir present it stays inert.
const CLIENT_DIR = "src/client";
const seamPlugin = {
  rules: {
    "use-alias-for-overridden": {
      meta: {
        type: "problem",
        docs: { description: "core must import SaaS-overridden modules via saas_else_core/*" },
        schema: [],
      },
      // No src/saas twin exists in this mirror, so the rule never reports.
      create() {
        return {};
      },
    },
  },
};

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "src/vite-sse-proxy.mjs", "src/vite-saas-resolver.mjs"] },

  // This template lives nested inside the private monorepo, which has its own
  // tsconfig.json above this one. Without an explicit tsconfigRootDir,
  // typescript-eslint's project service finds both as candidate roots while
  // walking the filesystem and refuses to guess. Pin it so config files here
  // (this file, vite.config.ts, etc.) parse the same once this directory is
  // bootstrapped into its own standalone repo.
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },

  // The synced core carries `eslint-disable seam/use-alias-for-overridden`
  // directives that are load-bearing upstream (where the rule fires) but inert
  // in this mirror. This repo doesn't author those directives, so don't flag
  // them as unused.
  { linterOptions: { reportUnusedDisableDirectives: "off" } },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "max-len": ["warn", { code: 160, ignoreStrings: true, ignoreTemplateLiterals: true, ignoreUrls: true, ignoreRegExpLiterals: true }],
    },
  },

  {
    files: ["src/server/**/*.ts"],
    languageOptions: {
      parserOptions: {
        project: "./tsconfig.server.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  {
    files: [`${CLIENT_DIR}/**/*.{ts,tsx}`],
    plugins: {
      "react-hooks": reactHooks,
      seam: seamPlugin,
    },
    languageOptions: {
      parserOptions: {
        project: "./tsconfig.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-hooks/set-state-in-effect": "off",
      "seam/use-alias-for-overridden": "error",
    },
  },

  // Type-aware promise checks. Async JSX handlers and fire-and-forget client
  // fetches are idiomatic, so floating promises are only enforced server-side.
  {
    files: ["src/{client,server}/**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: { attributes: false } }],
    },
  },
  {
    files: ["src/server/**/*.ts"],
    rules: { "@typescript-eslint/no-floating-promises": "error" },
  },
);
