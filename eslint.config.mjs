// ESLint flat configuration: strict TypeScript, React hooks, and accessibility rules.

import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import jsxA11y from "eslint-plugin-jsx-a11y";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default defineConfig([
  globalIgnores([".next/**", "out/**", "coverage/**", "next-env.d.ts", "agents/.processes/**", "public/engine-verify/**"]),
  js.configs.recommended,
  tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  jsxA11y.flatConfigs.strict,
  {
    rules: {
      // Every source file, including tests, holds at most 300 lines of code. Comment lines do not count, so that
      // comments can be as long as plain writing needs. A blank line outside a comment counts. Split a long file
      // rather than exempting it.
      "max-lines": ["error", { max: 300, skipComments: true }],
      // Narrow instead; an absence our own code cannot produce throws an Error.
      "@typescript-eslint/no-non-null-assertion": "error",
      // As strict, except that a scrolling `log` may take focus, so the keyboard can scroll it in
      // browsers that do not make scroll containers focusable (WCAG 2.1.1); so may a tab panel with nothing focusable in it.
      "jsx-a11y/no-noninteractive-tabindex": ["error", { tags: [], roles: ["log", "tabpanel", "region"], allowExpressionValues: false }], // a labelled scroll region takes tabIndex 0 so keyboard users can scroll it (the WAI-APG scrollable-region pattern)
    },
  },
]);
