import "../../tester";
import { RuleTester } from "oxlint/plugins-dev";

import { noWidenThenAssertRule } from "../../../../src/lint/anti-slop/rules/no-widen-then-assert";


const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

const error = { messageId: "widenThenAssert" };

tester.run("anti-slop/no-widen-then-assert", noWidenThenAssertRule, {
	invalid: [
		{
			code: "const source = { id: 'second' }; const widened: unknown = source; const parsed = widened as { readonly id: string };",
			errors: [error],
		},
	],
	valid: [
		"const source = { id: 'first' }; const widened: unknown = source;",
		"declare const input: unknown; const parsed = input as { readonly id: string };",
	],
});

function widen(declared: string, asserted: string, init = "{ a: 1 }") {
    return `const value: ${declared} = ${init}; const narrowed = value as ${asserted};`;
}

tester.run("anti-slop/no-widen-then-assert (branches)", noWidenThenAssertRule, {
  invalid: [
    ...[
      "{ a: number }",
      "number[]",
      "new () => User",
      "() => void",
      "{ [K in Keys]: number }",
      "[number]",
      "{ a: number } & { b: number }",
      "readonly number[]",
    ].map((asserted) => ({ code: widen("object", asserted), errors: [error], name: `object to ${asserted}` })),
    ...[
      "{ a: number }",
      "Record<string, number>",
      "Readonly<Record<string, number>>",
    ].map((asserted) => ({ code: widen("Record<string, unknown>", asserted), errors: [error], name: `record to ${asserted}` })),
    ...[
      "Readonly<Record<string, unknown>>",
      "{ [key: string]: unknown }",
      "Record<PropertyKey, any>",
      "Record<string | number, unknown>",
      "Record<symbol, unknown>",
      "Record<number, unknown>",
    ].map((declared) => ({ code: widen(declared, "{ a: number }"), errors: [error], name: `declared ${declared}` })),
    { code: "const source: { a: number } = load(); const value: Record<string, unknown> = source; const narrowed = value as {a: number};", errors: [error], name: "same syntax as evidence" },
    { code: "const source = { a: 1 }; const value: unknown = source; const narrowed = value as User;", errors: [error], name: "evidence through a const" },
    { code: "const value: unknown = load() as User; const narrowed = value as User;", errors: [error], name: "evidence from an assertion" },
    { code: "const value = { a: 1 } as unknown; const narrowed = value as User;", errors: [error], name: "broad initializer assertion" },
    { code: "const value = <unknown>{ a: 1 }; const narrowed = <User>value;", errors: [error], name: "angle-bracket initializer" },
    ...["`a`", "[1]", "() => 1", "class {}", "function () {}", "new Thing()"].map((init) => ({
      code: widen("unknown", "User", init),
      errors: [error],
      name: `known ${init}`,
    })),
    { code: "function f(source: User) { const value: unknown = source; return value as User; }", errors: [error], name: "annotated parameter evidence" },
    { code: "function f() { const value: unknown = { a: 1 }; return value as User; }", errors: [error], name: "inside a function" },
  ],
  valid: [
    widen("object", "object"),
    widen("object", "{}"),
    widen("object", "Base & { b: number }"),
    widen("object", "keyof Base"),
    widen("object", "string"),
    widen("Record<string, unknown>", "{ [key: string]: number }"),
    widen("Record<string, unknown>", "Record<string, unknown>"),
    widen("Record<string, unknown>", "Readonly"),
    widen("Record<string, unknown>", "Map<string, number>"),
    widen("Record<string, unknown>", "Types.Record<string, number>"),
    widen("Record<string, unknown>", "Record<string>"),
    widen("Record<string, unknown>", "Record"),
    "const source = load() as object; const value: unknown = source; const narrowed = value as User;",
    "function f() { return arguments as User; }",
    "class A { m() { return this as User; } }",
    widen("Record<string, unknown>", "string"),
    widen("Record<'a', unknown>", "{ a: number }"),
    widen("Record<string, string>", "{ a: string }"),
    widen("Record", "{ a: number }"),
    widen("Types.Record<string, unknown>", "{ a: number }"),
    widen("Readonly", "{ a: number }"),
    widen("{ [key: string]: unknown; b: number }", "{ a: number }"),
    widen("{ a: unknown }", "{ a: number }"),
    widen("{ [key: Key]: unknown }", "{ a: number }"),
    widen("string", "'a'", "'a'"),
    widen("unknown", "User", "load()"),
    widen("unknown", "User", "globalThing"),
    widen("unknown", "User", "value"),
    widen("unknown", "User", "(load() as object)"),
    "const source: unknown = load(); const value: unknown = source; const narrowed = value as User;",
    "const source: User = load(); function f() { const value: unknown = source; return value as User; }",
    "let source = { a: 1 }; const value: unknown = source; const narrowed = value as User;",
    "let source = { a: 1 }; source = { a: 2 }; const value: unknown = source; const narrowed = value as User;",
    "function f(source) { const value: unknown = source; return value as User; }",
    "const value = load() as unknown; const narrowed = value as User;",
    "const narrowed = owner.value as User;",
    "const narrowed = undeclared as User;",
    "let value: unknown = { a: 1 }; const narrowed = value as User;",
    "const value: unknown = { a: 1 }; value = 2; const narrowed = value as User;",
    "const { value }: { value: unknown } = source; const narrowed = value as User;",
    "function value() {} const narrowed = value as User;",
    "function g() { return value as User; } const value: unknown = { a: 1 };",
    "const value: unknown = { a: 1 }; function f() { return value as User; }",
  ],
});
