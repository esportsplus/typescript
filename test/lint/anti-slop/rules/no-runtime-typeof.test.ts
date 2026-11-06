import "../../tester";
import { RuleTester } from "oxlint/plugins-dev";

import { noRuntimeTypeofRule } from "../../../../src/lint/anti-slop/rules/no-runtime-typeof";


const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

const error = { messageId: "runtimeTypeof" };

const allowInTypeGuards = [{ allowInTypeGuards: true }];

tester.run("anti-slop/no-runtime-typeof", noRuntimeTypeofRule, {
	invalid: [
		{ code: 'if (typeof input === "string") use(input);', errors: [error] },
		{ code: "if (typeof input === undefined) use(input);", errors: [error] },
		{
			code: 'function isString(value: unknown): value is string { return typeof value === "string"; }',
			errors: [error],
		},
		{
			code: 'function parse(value: unknown): string { if (typeof value !== "string") throw new Error(); return value; }',
			errors: [error],
			options: allowInTypeGuards,
		},
		{
			code: 'function isString(value: unknown): value is string { const check = () => typeof value === "string"; return check(); }',
			errors: [error],
			options: allowInTypeGuards,
		},
	],
	valid: [
		'const isServer = typeof document === "undefined";',
		'const hasStorage = typeof localStorage !== "undefined";',
		'if (typeof globalThis.crypto === "undefined") throw new Error("no crypto");',
		'const missing = "undefined" === typeof process;',
		"const value = input;",
		{
			code: 'function isString(value: unknown): value is string { return typeof value === "string"; }',
			options: allowInTypeGuards,
		},
		{
			code: 'const isString = (value: unknown): value is string => typeof value === "string";',
			options: allowInTypeGuards,
		},
		{
			code: 'function assertString(value: unknown): asserts value is string { if (typeof value !== "string") throw new Error(); }',
			options: allowInTypeGuards,
		},
	],
});

tester.run("anti-slop/no-runtime-typeof (branches)", noRuntimeTypeofRule, {
  invalid: [
    { code: "const ok = typeof value === 'string';", errors: [error], name: "top level with type guards allowed", options: [{ allowInTypeGuards: true }] },
    { code: "const kind = typeof value;", errors: [error], name: "bare typeof" },
    { code: "const ok = typeof value < 'undefined';", errors: [error], name: "non-equality comparison" },
  ],
  valid: [],
});
