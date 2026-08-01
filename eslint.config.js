import { defineConfig, globalIgnores } from 'eslint/config'

import globals from 'globals'

import js from '@eslint/js'

import ts from 'typescript-eslint'

import stylistic from '@stylistic/eslint-plugin'

import promise from 'eslint-plugin-promise'
import regexp from 'eslint-plugin-regexp'

import jest from 'eslint-plugin-jest'

export default defineConfig([
  globalIgnores(['node_modules', 'dist', 'coverage']),
  js.configs.recommended,
  ts.configs.recommended,
  {
    name: 'stylistic/customized',
    ...stylistic.configs.customize({
      indent: 2,
      quotes: 'single',
      semi: false,
      commaDangle: 'never',
      jsx: true,
      braceStyle: '1tbs',
      arrowParens: true,
      blockSpacing: true, // bracketSpacing: true
      quoteProps: 'consistent',
      jsxQuotes: false, // jsxSingleQuote: false
      jsxBracketSameLine: true, // bracketSameLine: true
      maxLen: 80 // printWidth: 80
    })
  },
  {
    name: 'promise/recommended',
    ...promise.configs['flat/recommended']
  },
  {
    name: 'regexp/recommended',
    ...regexp.configs['flat/recommended']
  },
  {
    name: 'jest/recommended',
    files: ['**/*.{test,spec}.ts'],
    ...jest.configs['flat/recommended']
  },
  {
    name: 'others',
    languageOptions: {
      globals: {
        ...globals.es2022,
        ...globals.node
      }
    },
    rules: {
      // endOfLine: 'lf'
      'linebreak-style': ['error', 'unix'],

      // useTabs: false
      'no-tabs': 'error',

      // singleAttributePerLine: false
      '@stylistic/jsx-max-props-per-line': ['off']
    }
  }
])
