import js from "@eslint/js";
import globals from "globals";

export default [
  {
    ignores: ["node_modules/**", "web/**", "eslint.config.js"],
  },
  js.configs.recommended,
  {
    files: ["lib/**/*.js", "server/**/*.js", "hooks/**/*.js", "hooks/**/*.mjs", "cli/**/*.mjs", "adapters/**/*.js", "test/**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    rules: {
      "no-unused-vars": ["error", { caughtErrors: "none", args: "none", varsIgnorePattern: "^_" }],
      "no-empty": ["error", { allowEmptyCatch: true }],
      "preserve-caught-error": "off",
      "no-useless-assignment": "off",
    },
  },
  {
    files: ["test/**/*.mjs"],
    rules: {
      "no-unused-vars": "off",
    },
  },
];
