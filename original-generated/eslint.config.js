import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/.git/**",
      "**/.build/**",
      "**/dist/**",
      "**/coverage/**",
      "**/.cache/**",
    ],
  },
  ...tseslint.configs.recommended,
  {
    files: ["backend/src/**/*.js"],
    languageOptions: { sourceType: "module" },
    rules: {
      "no-constant-condition": "error",
      "no-debugger": "error",
      "no-unreachable": "error",
    },
  },
);
