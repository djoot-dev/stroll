import js from '@eslint/js'
import pluginVue from 'eslint-plugin-vue'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: ['dist/**', 'src-tauri/**', 'site/**', 'node_modules/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...pluginVue.configs['flat/essential'],
  {
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
  },
  {
    files: ['**/*.vue'],
    languageOptions: {
      parserOptions: {
        parser: tseslint.parser,
      },
    },
  },
  {
    files: ['**/*.{ts,tsx,vue}'],
    rules: {
      // TypeScript (vue-tsc) checks undefined identifiers and DOM lib types accurately.
      'no-undef': 'off',
    },
  },
  {
    files: ['*.config.{js,ts,mjs,cjs}', 'eslint.config.js'],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },
  {
    rules: {
      // Vue reactivity pitfalls
      'vue/no-setup-props-reactivity-loss': 'error',
      'vue/no-ref-object-reactivity-loss': 'error',
      'vue/no-watch-after-await': 'error',
      'vue/no-lifecycle-after-await': 'error',

      // Unused emits, props, refs, and template vars
      'vue/no-unused-emit-declarations': 'error',
      'vue/no-unused-properties': [
        'error',
        {
          groups: ['props', 'data', 'computed', 'methods', 'setup'],
        },
      ],
      'vue/no-unused-refs': 'error',

      // Dead code & unused variables
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],

      // Allow single-word component names if any exist (e.g. App.vue)
      'vue/multi-word-component-names': 'off',

      // tsconfig targets ES2021 where ErrorOptions ({ cause }) is not in lib
      'preserve-caught-error': 'off',
    },
  },
  {
    files: ['**/__tests__/**/*.{ts,tsx,vue}'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      'vue/no-unused-emit-declarations': 'off',
    },
  },
)
