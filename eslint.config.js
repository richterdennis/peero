import { defineConfig, globalIgnores } from 'eslint/config';
import js from '@eslint/js';
import css from '@eslint/css';
import html from '@html-eslint/eslint-plugin';
import markdown from '@eslint/markdown';
import stylistic from '@stylistic/eslint-plugin';
import globals from 'globals';

const declarations = ['const', 'let', 'var'];
const multilineCall = {
	selector: [
		'ExpressionStatement[expression.type="CallExpression"]',
		'ExpressionStatement[expression.expression.type="CallExpression"]',
		'ExpressionStatement[expression.type="AwaitExpression"][expression.argument.type="CallExpression"]',
		'ExpressionStatement[expression.type="AwaitExpression"][expression.argument.expression.type="CallExpression"]',
	].join(', '),
	lineMode: 'multiline',
};

const returnGuard = {
	selector: 'IfStatement[consequent.type="ReturnStatement"]:not([alternate])',
	lineMode: 'singleline',
};

export default defineConfig([
	globalIgnores(['dist/', '.test-*/']),
	{
		'files': ['**/*.js'],
		'extends': [
			js.configs.recommended,
			stylistic.configs.customize({
				indent: 'tab',
				quotes: 'single',
				semi: true,
				braceStyle: '1tbs',
				arrowParens: true,
			}),
		],
		'rules': {
			'curly': ['error', 'multi-line', 'consistent'],
			'no-use-before-define': ['error', { functions: false }],
			'prefer-template': 'error',

			'@stylistic/quote-props': ['error', 'consistent-as-needed', { keywords: true }],
			'@stylistic/operator-linebreak': ['error', 'before', { overrides: { '=': 'after' } }],
			'@stylistic/keyword-spacing': 'error',
			'@stylistic/padding-line-between-statements': ['error', {
				blankLine: 'always',
				prev: '*',
				next: declarations,
			}, {
				blankLine: 'any',
				prev: declarations,
				next: declarations,
			}, {
				blankLine: 'always',
				prev: [
					'return',
					'throw',
					{ selector: 'IfStatement[consequent.type=/^(Return|Throw)Statement$/]:not([alternate])' },
					'multiline-block-like',
					multilineCall,
					{ selector: 'VariableDeclaration[declarations.0.init.type="ObjectExpression"]', lineMode: 'multiline' },
				],
				next: '*',
			}, {
				blankLine: 'any',
				prev: returnGuard,
				next: [returnGuard, 'singleline-return'],
			}],
			'@stylistic/quotes': ['error', 'single', { avoidEscape: true }],
			'@stylistic/brace-style': ['error', 'stroustrup'],
		},
	},
	{
		files: ['src/**/*.js', 'test/browser.test.js'],
		languageOptions: { globals: globals.browser },
	},
	{
		files: ['eslint.config.js', 'scripts/**/*.js', 'test/**/*.js'],
		languageOptions: { globals: globals.node },
	},
	{
		'files': ['**/*.html'],
		'extends': [html.configs.recommended],
		'language': 'html/html',
		'rules': {
			'html/use-baseline': 'off',
			'html/indent': ['error', 'tab'],
		},
	},
	{
		'files': ['**/*.css'],
		'extends': [css.configs.recommended],
		'language': 'css/css',
		'rules': {
			'css/use-baseline': 'off',
			'css/no-invalid-properties': ['error', { allowUnknownVariables: true }],
		},
	},
	markdown.configs.recommended,
]);
