import "../../tester";
import { RuleTester } from "oxlint/plugins-dev";

import { noKnownValueWideningRule } from "../../../../src/lint/anti-slop/rules/no-known-value-widening";


const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

const error = { messageId: "widening" };

const prelude = "type Command = () => void; const startCommand = () => {};";

tester.run("anti-slop/no-known-value-widening", noKnownValueWideningRule, {
	valid: [
		`${prelude} const commands: Record<string, Command> = {};`,
		`${prelude} type Index<T> = Record<string, T>; const commands: Index<Command> = {};`,
		`${prelude} class Registry { commands: Record<string, Command> = {}; }`,
		`${prelude} class Registry { accessor commands: Record<string, Command> = {}; }`,
		`${prelude} let commands: Record<string, Command>; commands = {};`,
		`${prelude} function create(): Record<string, Command> { return {}; }`,
		`${prelude} const create = (): Record<string, Command> => ({});`,
		`${prelude} const commands = {} as Record<string, Command>;`,
		`${prelude} const commands = <Record<string, Command>>{};`,
		`${prelude} const commands = { start: startCommand };`,
		`${prelude} const commands = { start: startCommand } as const;`,
		`${prelude} const commands = { start: startCommand } satisfies Record<string, Command>;`,
		`${prelude} type Commands = Record<string, Command>; const commands = { start: startCommand } as const satisfies Commands;`,
		`${prelude} interface Commands { readonly start: Command } const commands: Commands = { start: startCommand };`,
		`${prelude} type Commands = { readonly start: Command }; const commands: Commands = { start: startCommand };`,
		`${prelude} type PermissionLevels = { readonly [Level in Permission]: number }; const levels: PermissionLevels = { admin: 1 };`,
		`${prelude} function create() { return { start: startCommand }; }`,
		`${prelude} interface Commands { readonly start: Command } function create(): Commands { return { start: startCommand }; }`,
		`${prelude} declare function make(): Record<string, Command>; const commands: Record<string, Command> = make();`,
		`${prelude} import { Commands } from './types'; const commands: Commands = { start: startCommand };`,
		`${prelude} type Diet = 'vegan' | 'omnivore'; const labels: Record<Diet, string> = { vegan: 'V', omnivore: 'O' };`,
		`${prelude} type Diet = 'vegan' | 'omnivore'; type Labels = Record<Diet, string>; const labels: Labels = { vegan: 'V', omnivore: 'O' };`,
		`${prelude} type Diet = 'vegan' | 'omnivore'; const labels: Readonly<Record<Diet, string>> = { vegan: 'V', omnivore: 'O' };`,
		`${prelude} const labels: Record<'a' | 'b', number> = { a: 1, b: 2 };`,
		`${prelude} type Index<Key extends PropertyKey, Value> = Record<Key, Value>; const commands: Index<'start', Command> = { start: startCommand };`,
		"function isString(value: unknown): value is string { return true; } declare const input: unknown; isString(input);",
		"function isString(value: string | unknown): value is string { return true; } declare const input: string | unknown; isString(input);",
		"function isString(value: unknown): value is string { return true; } declare function readInput(): unknown; isString(readInput());",
	],
	invalid: [
		{ code: "const value: unknown = {};", errors: [error] },
		{ code: "const value: object = {};", errors: [error] },
		{ code: "let value: unknown; value = {};", errors: [error] },
		{ code: "function create(): unknown { return {}; }", errors: [error] },
		{
			code: `${prelude} const commands: Record<string, Command> = { start: startCommand };`,
			errors: [error],
		},
		{
			code: `${prelude} const commands: { [key: string]: Command } = { start: startCommand };`,
			errors: [error],
		},
		{
			code: `${prelude} const commands: { [K in string]: Command } = { start: startCommand };`,
			errors: [error],
		},
		{
			code: `${prelude} const commands: { start: Command } = { start: startCommand };`,
			errors: [error],
		},
		{
			code: `${prelude} const commands = { start: startCommand } as Record<string, Command>;`,
			errors: [error],
		},
		{
			code: `${prelude} const commands = ({ start: startCommand } as Record<string, Command>) as object;`,
			errors: 1,
		},
		{
			code: `${prelude} class Registry { commands: Record<string, Command> = { start: startCommand }; }`,
			errors: [error],
		},
		{
			code: `${prelude} let commands: Record<string, Command>; commands = { start: startCommand };`,
			errors: [error],
		},
		{
			code: `${prelude} function create(): Record<string, Command> { return { start: startCommand }; }`,
			errors: [error],
		},
		{
			code: `${prelude} function create(): { start: Command } { return { start: startCommand }; }`,
			errors: [error],
		},
		{
			code: `${prelude} const source = { start: startCommand }; const commands: Record<string, Command> = source;`,
			errors: [error],
		},
		{
			code: `${prelude} type Open = Record<string, Command>; const source = { start: startCommand }; const commands: Open = source;`,
			errors: [error],
		},
		{
			code: `${prelude} type Open = { [key: string]: Command }; const source = { start: startCommand }; const commands: Open = source;`,
			errors: [error],
		},
		{
			code: `${prelude} type Open = { [key in string]: Command }; const source = { start: startCommand }; const commands: Open = source;`,
			errors: [error],
		},
		{
			code: `${prelude} type Open = Readonly<Record<string, Command>>; const source = { start: startCommand }; const commands: Open = source;`,
			errors: [error],
		},
		{
			code: `${prelude} function outer() { type Open = Record<string, Command>; const commands: Open = { start: startCommand }; }`,
			errors: [error],
		},
		{
			code: `${prelude} type Index<T> = Record<string, T>; const commands: Index<Command> = { start: startCommand };`,
			errors: [error],
		},
		{
			code: `${prelude} type Identity<T> = T; const commands: Identity<Record<string, Command>> = { start: startCommand };`,
			errors: [error],
		},
		{
			code: `${prelude} type Index<T> = Record<string, T>; type CommandsByName = Index<Command>; const commands: CommandsByName = { start: startCommand };`,
			errors: [error],
		},
		{
			code: `${prelude} type Index<T = Command> = Record<string, T>; const commands: Index = { start: startCommand };`,
			errors: [error],
		},
		{
			code: `${prelude} type Key = string; const commands: Record<Key, Command> = { start: startCommand };`,
			errors: [error],
		},
		{
			code: `${prelude} const commands: Record<PropertyKey, Command> = { start: startCommand };`,
			errors: [error],
		},
		{
			code: `${prelude} const commands: Record<string | 'start', Command> = { start: startCommand };`,
			errors: [error],
		},
		{ code: "const value: unknown = 1;", errors: [error] },
		{ code: "const value: object = [];", errors: [error] },
		{
			code: "function isString(value: unknown): value is string { return true; } isString('known');",
			errors: [error],
		},
		{
			code: "function isString(value: unknown): value is string { return true; } const known = 'known'; isString(known);",
			errors: [error],
		},
		{
			code: "function isString(value: string | unknown): value is string { return true; } isString('known');",
			errors: [error],
		},
		{
			code: "function isString(value: unknown): value is string { return true; } function check(known: string): boolean { return isString(known); }",
			errors: [error],
		},
		{
			code: "const isString = (value: unknown): value is string => true; const known: string = getValue(); isString(known);",
			errors: [error],
		},
		{
			code: "type User = { readonly id: string }; function isUser(value: unknown): value is User { return true; } function parse(): User { return { id: 'known' }; } const user = parse(); isUser(user);",
			errors: [error],
		},
	],
});

const guard = "function isString(value: unknown): value is string { return true; }";

const target = "Record<string, Command>";

const known = "{ start: startCommand }";

tester.run("anti-slop/no-known-value-widening (branches)", noKnownValueWideningRule, {
	valid: [
		`${prelude} const commands: ${target} = undeclared;`,
		`${prelude} const a: ${target} = b; const b: ${target} = a;`,
		`${prelude} let source = ${known}; const commands: ${target} = source;`,
		`${prelude} function f(source) { const commands: ${target} = source; }`,
		`${prelude} var source = ${known}; var source = ${known}; const commands: ${target} = source;`,
		`${prelude} const guards = { isString: (value: unknown): value is string => true }; guards.isString("a");`,
		`${prelude} function f(isString) { isString("a"); }`,
		`${prelude} class Guard {} Guard("a");`,
		`${prelude} let isString; isString("a");`,
		`${prelude} const isString = guards.isString; isString("a");`,
		`${prelude} var isString = (value: unknown): value is string => true; var isString = (value: unknown): value is string => true; isString("a");`,
		`${prelude} function check(this: Base): this is Derived { return true; } check("a");`,
		`${prelude} function check(value: unknown): other is string { return true; } check("a");`,
		`${prelude} ${guard} isString();`,
		`${prelude} ${guard} isString(...values);`,
		`${prelude} function isString(value): value is string { return true; } isString("a");`,
		`${prelude} function isString(value: string | number): value is string { return true; } isString("a");`,
		`${prelude} ${guard} isString(load() as unknown);`,
		`${prelude} ${guard} function make() { return "a"; } isString(make());`,
		`${prelude} ${guard} isString(load());`,
		`${prelude} ${guard} isString(undeclared);`,
		`${prelude} ${guard} function f(v) { isString(v); }`,
		`${prelude} ${guard} var v = "a"; var v = "b"; isString(v);`,
		`${prelude} ${guard} function v() {} isString(v);`,
		`${prelude} ${guard} function f({ v }) { isString(v); }`,
		`${prelude} ${guard} let v = "a"; isString(v);`,
		`${prelude} class Registry { commands: ${target}; }`,
		`${prelude} class Registry { accessor commands: ${target}; }`,
		`${prelude} let commands: ${target} = {}; commands += other;`,
		`${prelude} owner.commands = ${known};`,
		`${prelude} undeclared = ${known};`,
		`${prelude} function f(commands: ${target}) { commands = ${known}; }`,
		`${prelude} let { commands } = registry; commands = ${known};`,
		`${prelude} function create(): ${target} { return; }`,
	],
	invalid: [
		{ name: "non-null source", code: `${prelude} const source = ${known}; const commands: ${target} = source!;`, errors: [error] },
		{ name: "guard IIFE", code: `${prelude} ((value: unknown): value is string => true)("a");`, errors: [error] },
		{ name: "non-null argument", code: `${prelude} ${guard} const value = "a"; isString(value!);`, errors: [error] },
		{ name: "asserted argument", code: `${prelude} ${guard} isString(load() as string);`, errors: [error] },
		{ name: "angle-bracket argument", code: `${prelude} ${guard} isString(<string>load());`, errors: [error] },
		{ name: "satisfies argument", code: `${prelude} ${guard} isString("a" satisfies string);`, errors: [error] },
		{ name: "typed call argument", code: `${prelude} ${guard} function make(): string { return "a"; } isString(make());`, errors: [error] },
		{ name: "annotated argument", code: `${prelude} ${guard} const v: string = load(); isString(v);`, errors: [error] },
		{ name: "annotated parameter argument", code: `${prelude} ${guard} function f(v: string) { isString(v); }`, errors: [error] },
		{ name: "string key", code: `${prelude} class Registry { "commands": ${target} = ${known}; }`, errors: [{ message: /property `commands`/ }] },
		{ name: "computed key", code: `${prelude} class Registry { [key]: ${target} = ${known}; }`, errors: [{ message: /property `key`/ }] },
		{ name: "private key", code: `${prelude} class Registry { #commands: ${target} = ${known}; }`, errors: [{ message: /property `commands`/ }] },
		{ name: "accessor", code: `${prelude} class Registry { accessor commands: ${target} = ${known}; }`, errors: [error] },
		{ name: "method return", code: `${prelude} class Registry { create(): ${target} { return ${known}; } }`, errors: [{ message: /`create`/ }] },
		{ name: "anonymous return", code: `${prelude} call(function (): ${target} { return ${known}; });`, errors: [{ message: /`anonymous function`/ }] },
		{ name: "angle-bracket assertion", code: `${prelude} const commands = <${target}>${known};`, errors: [error] },
		{ name: "member computed key", code: `${prelude} class Registry { [keys.commands]: ${target} = ${known}; }`, errors: [{ message: /property `keys.commands`/ }] },
		{ name: "nested angle-bracket assertions", code: `${prelude} const commands = <unknown><${target}>${known};`, errors: 1 },
	],
});

const targetCases = [
	"const c: {} = { start: startCommand };",
	"type Box<T> = T; function f<T>() { const c: Box<T> = { start: startCommand }; }",
	"const c: Types.Target = { start: startCommand };",
	"const c: Readonly = { start: startCommand };",
	"const c: Record<'start', Command> = { start: startCommand };",
	"const c: Record<Types.Key, Command> = { start: startCommand };",
	"type L = { start: Command }; const c: L = { start: startCommand };",
	"type M = { [K in 'start']: Command }; const c: M = { start: startCommand };",
	"type S = string; const c: S = 'start';",
	"type A = Missing; const c: A = { start: startCommand };",
	"type A = B; type B<T> = Record<string, T>; const c: A = { start: startCommand };",
	"type A = Types.Target; const c: A = { start: startCommand };",
	"type Box<T> = T; const c: Box<string> = 'start';",
	"type Box<T> = T; const c: Box = { start: startCommand };",
	"type R = Readonly; const c: R = { start: startCommand };",
	"type R = Record<'start', Command>; const c: R = { start: startCommand };",
	"const c: Record<'a' | 'b', Command> = { a: startCommand };",
	"type K<T> = T; const c: Record<K<string>, Command> = { start: startCommand };",
	"type K = J; type J = K; const c: Record<K, Command> = { start: startCommand };",
	"type Self = Self; const c: Self = { start: startCommand };",
	"type Inner<T> = T; type Outer<T> = Inner<T>; const c: Outer<unknown> = { start: startCommand };",
	"type G<T> = T; type H = G<Types.X>; const c: H = { start: startCommand };",
];

const targetReported = [
	"const c: Record = { start: startCommand };",
	"type U = unknown; const c: U = { start: startCommand };",
	"type O = object; const c: O = { start: startCommand };",
	"type I = { [k: string]: Command }; const c: I = { start: startCommand };",
	"type M = { [K in string]: Command }; const c: M = { start: startCommand };",
	"type Box<T> = T; const c: Box<Record<string, Command>> = { start: startCommand };",
	"type R<T> = Readonly<Record<string, T>>; const c: R<Command> = { start: startCommand };",
	"type R = Readonly<{ [k: string]: Command }>; const c: R = { start: startCommand };",
	"type R = Record<string, Command>; const c: R = { start: startCommand };",
	"const c: Record<string | 'start', Command> = { start: startCommand };",
	"const c: Record<PropertyKey, Command> = { start: startCommand };",
	"type K = string; const c: Record<K, Command> = { start: startCommand };",
	"type D<T> = Record<T, Command>; const c: D<string> = { start: startCommand };",
	"type D<T> = { [K in T]: Command }; const c: D<string> = { start: startCommand };",
	"type D<T> = Record<T, Command>; type E<T> = D<T>; const c: E<string> = { start: startCommand };",
];

tester.run("anti-slop/no-known-value-widening (widening targets)", noKnownValueWideningRule, {
	valid: targetCases.map((code) => `${prelude} ${code}`),
	invalid: targetReported.map((code) => ({ code: `${prelude} ${code}`, errors: 1 })),
});
