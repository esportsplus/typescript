import "../../tester";
import { RuleTester } from "oxlint/plugins-dev";

import { noUnsafeDictionaryTypeRule } from "../../../../src/lint/anti-slop/rules/no-unsafe-dictionary-type";


const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

const error = { messageId: "unsafeDictionary" };

tester.run("anti-slop/no-unsafe-dictionary-type", noUnsafeDictionaryTypeRule, {
	valid: [
		"type Commands = Record<string, Command>;",
		"type Metadata = Record<PropertyKey, JsonValue>;",
		"type PermissionLevels = Record<Permission, number>;",
		"type Indexed = { [key: string]: Command };",
		"type CompatibleIndexes = { [index: number]: Command; [key: string]: Command | OtherCommand };",
		"type Exhaustive = { [K in Permission]: number };",
		"type Allowed = Record<string, { payload: unknown }>;",
		"type AlsoAllowed = Record<string, Result<Data, unknown>>;",
		"type Index<T> = Record<string, T>; type EntityIndex<T extends Entity> = Record<string, T>;",
		"type Safe = Index<Command>; type Index<T> = Record<string, T>;",
		"type A = Map<string, unknown>; type B = ReadonlyMap<string, unknown>; type C = WeakMap<object, unknown>;",
		"import { Record } from './local'; type A = Record<string, unknown>;",
		"type Record<K, V> = { key: K; value: V }; type A = Record<string, unknown>;",
		"type Readonly<T> = { value: T }; type A = Record<string, Readonly<unknown>>;",
		"type NonNullable<T> = { value: T }; type A = Record<string, NonNullable<unknown>>;",
		"type Value<T> = T; type Index<T = Command, U = Value<T>> = Record<string, U>; type A = Index;",
		"interface Owner { readonly id: string } type A = Record<string, unknown & Owner>;",
		"interface Owner { readonly id: string } interface Child extends Owner {} type A = Record<string, Child>;",
		"interface Owner { readonly id: string } interface Child extends Owner { readonly __brand?: never } type A = Record<string, Child>;",
		"interface Escape {} interface Escape { readonly id: string } type A = Record<string, Escape>;",
		"interface Escape { readonly id: string } interface Escape {} type A = Record<string, Escape>;",
		"interface Owner { readonly id: string } type A = Record<string, object & Owner>;",
		"type Wrap<T> = { readonly wrapped: T }; type Inner<T, U> = { readonly value: T } & Wrap<U>; type Outer<T, U> = Record<string, Inner<T, U>>; declare function f<T, U>(): Outer<T, U>;",
		"type WithSchema<T extends Record<string, unknown>> = (schema: T) => void;",
		"function run<T extends Record<string, unknown>>(input: T): T { return input; }",
		"declare class Store<T extends Record<string, unknown>> { read(): T }",
		"type Deep<T extends Readonly<Record<string, unknown>>> = T;",
	],
	invalid: [
		{ code: "type A = Record<string, unknown>;", errors: [error] },
		{ code: "type A = { [key: string]: any };", errors: [error] },
		{ code: "type A = { [index: number]: Command; [key: string]: unknown | Command };", errors: 1 },
		{ code: "type A = { [K in PropertyKey]: object };", errors: [error] },
		{ code: "type A = { [K in PropertyKey]: NonNullable<unknown> };", errors: [error] },
		{ code: "type A = { [key: string]: NonNullable<unknown> };", errors: [error] },
		{ code: "type A = Record<string, {}>;", errors: [error] },
		{ code: "interface Escape {} type A = Record<string, Escape>;", errors: [error] },
		{
			code: "interface Escape { readonly __brand?: never } type A = Record<string, Escape>;",
			errors: [error],
		},
		{
			code: "type Escape = { readonly __brand?: never }; type A = Record<string, Escape>;",
			errors: [error],
		},
		{ code: "type A = Record<string, { readonly __brand?: never }>;", errors: [error] },
		{ code: "type A = Record<string, string | unknown>;", errors: [error] },
		{ code: "interface Escape {} type A = Record<string, string | Escape>;", errors: [error] },
		{ code: "type A = Record<string, unknown & {}>;", errors: [error] },
		{
			code: "interface Owner { readonly id: string } type A = Record<string, any & Owner>;",
			errors: [error],
		},
		{ code: "type Escape = unknown; type A = Record<string, Escape>;", errors: [error] },
		{ code: "type Dict = Record<string, unknown>;", errors: [error] },
		{ code: "type A = Readonly<Partial<Required<(Record<string, unknown>)>>>;", errors: [error] },
		{ code: "type A = { readonly [key: string]: unknown };", errors: [error] },
		{ code: "type A = { readonly [K in string]: unknown };", errors: [error] },
		{ code: "type Source = Record<string, unknown>; type A = Pick<Source, string>;", errors: 2 },
		{ code: "type Source = Record<string, unknown>; type A = Omit<Source, never>;", errors: 2 },
		{ code: "type Index<T> = Record<string, T>; type A = Index<unknown>;", errors: 1 },
		{ code: "interface A { [key: string]: unknown }", errors: [error] },
		{ code: "type A = Readonly<Record<string, unknown>>;", errors: 1 },
		{ code: "type A = Record<string, Readonly<unknown>>;", errors: [error] },
		{ code: "type A = Record<string, Partial<unknown>>;", errors: [error] },
		{ code: "type A = Record<string, Required<unknown>>;", errors: [error] },
		{ code: "type Escape = Readonly<unknown>; type A = Record<string, Escape>;", errors: 1 },
		{
			code: "type Wrapped<T> = Readonly<T>; type A = Record<string, Wrapped<unknown>>;",
			errors: 1,
		},
		{ code: "type A = Record<string, NonNullable<unknown>>;", errors: [error] },
		{ code: "type Escape = NonNullable<unknown>; type A = Record<string, Escape>;", errors: 1 },
		{
			code: "type Unsafe = Record<string, unknown>; const x: Unsafe = {}; const y: Unsafe = {};",
			errors: 1,
		},
		{
			code: "type Unsafe = Record<string, unknown>; type AlsoUnsafe = Unsafe; const x: Unsafe = {};",
			errors: 2,
		},
		{ code: "type Index<T = unknown> = Record<string, T>; type A = Index;", errors: 1 },
		{
			code: "type Index<T, U = T> = Record<string, U>; type A = Index<string, unknown>;",
			errors: 1,
		},
		{ code: "type Index<T, U = T> = Record<string, U>; type A = Index<unknown>;", errors: 1 },
		{
			code: "type Value<T> = T; type Index<T, U = Value<T>> = Record<string, U>; type A = Index<unknown>;",
			errors: 1,
		},
		{
			code: "type Marker<T> = { readonly __brand?: never }; type Index<T, U = Marker<T>> = Record<string, U>; type A = Index<Item>;",
			errors: 1,
		},
		{
			code: "function outer() { type Identity<T> = T; type A = Record<string, Identity<unknown>>; }",
			errors: 1,
		},
		{
			code: "function local() { type Record<K, V> = { key: K; value: V }; type A = Record<string, unknown>; } function global() { type A = Record<string, unknown>; }",
			errors: 1,
		},
	],
});

tester.run("anti-slop/no-unsafe-dictionary-type (branches)", noUnsafeDictionaryTypeRule, {
  valid: ["interface Scores { [name: string]: number }", "let value: Types.Dictionary;"],
  invalid: [],
});

const dictionaryCases = [
  "type D<T, U> = Record<string, U>; let x: D<string>;",
  "let x: { [k: string]: readonly unknown[] };",
  "let x: Record<string, Partial>;",
  "let x: Record<string, Types.Value>;",
  "type V<T> = T; let x: Record<string, V>;",
  "type D<T> = Record<string, T>; let x: D;",
  "let x: Record<string, string & object>;",
  "interface Full { a: string } let x: Record<string, Full>;",
  "interface Twice {} interface Twice {} let x: Record<string, Twice>;",
  "interface Child extends Base {} let x: Record<string, Child>;",
  "let x: Record<string, { a?: string }>;",
  "let x: Record<string, { a: never }>;",
  "let x: Pick;",
  "let x: Record<string>;",
  "let x: Readonly;",
  "export { a };",
  "let x: { [K in Keys] };",
  "type Record<K, V> = { a: V }; let x: Record<string, unknown>;",
  "let x: Types.Dictionary<unknown>;",
  "type Loop = Loop; let x: Record<string, Loop>;",
  "type Self<T> = Self<T>; let x: Self<unknown>;",
  "type Wrap<T> = Record<string, T>; type Outer<T> = Wrap<T>; let x: Outer<string>;",
  "type Key<T> = T; let x: Record<string, Key<Key<unknown>>>;",
];

const dictionaryReported = [
  "let x: Record<string, Partial<unknown>>;",
  "type V<T = unknown> = T; let x: Record<string, V>;",
  "type D<T> = Record<string, T>; let x: D<unknown>;",
  "let x: Record<string, unknown & object>;",
  "let x: Record<string, any & string>;",
  "interface Empty {} let x: Record<string, Empty>;",
  "export interface Never { a?: never } let x: Record<string, Never>;",
  "let x: Record<string, { a?: never }>;",
  "let x: Pick<Record<string, unknown>, 'a'>;",
  "let x: Readonly<Record<string, unknown>>;",
  "type Wrap<T> = Record<string, T>; type Outer<T> = Wrap<T>; let x: Outer<unknown>;",
];

tester.run("anti-slop/no-unsafe-dictionary-type (dictionary types)", noUnsafeDictionaryTypeRule, {
  valid: dictionaryCases,
  invalid: dictionaryReported.map((code) => ({ code: code, errors: 1 })),
});
