import "../../tester";
import { RuleTester } from "oxlint/plugins-dev";

import { noRuntimeTypeofRule } from "../../../../src/lint/anti-slop/rules/no-runtime-typeof";


const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

const error = { messageId: "runtimeTypeof" };

const allowInTypeGuards = [{ allowInTypeGuards: true }];

tester.run("anti-slop/no-runtime-typeof", noRuntimeTypeofRule, {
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
	invalid: [
		{ code: 'if (typeof input === "string") use(input);', errors: [error] },
		{ code: "if (typeof input === undefined) use(input);", errors: [error] },
		{
			code: 'function isString(value: unknown): value is string { return typeof value === "string"; }',
			errors: [error],
		},
		{
			code: 'function parse(value: unknown): string { if (typeof value !== "string") throw new Error(); return value; }',
			options: allowInTypeGuards,
			errors: [error],
		},
		{
			code: 'function isString(value: unknown): value is string { const check = () => typeof value === "string"; return check(); }',
			options: allowInTypeGuards,
			errors: [error],
		},
	],
});

tester.run("anti-slop/no-runtime-typeof (branches)", noRuntimeTypeofRule, {
  valid: [],
  invalid: [
    { name: "top level with type guards allowed", code: "const ok = typeof value === 'string';", options: [{ allowInTypeGuards: true }], errors: [error] },
    { name: "bare typeof", code: "const kind = typeof value;", errors: [error] },
    { name: "non-equality comparison", code: "const ok = typeof value < 'undefined';", errors: [error] },
  ],
});
