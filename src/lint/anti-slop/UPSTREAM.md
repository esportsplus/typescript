# Vendored: dmmulroy/anti-slop

- Source: https://github.com/dmmulroy/anti-slop (`src/rules`, `src/shared`)
- Commit: `13909c9e07590f5a85d93c62712259fe14a883f7` (2026-10-13)
- License: MIT, Copyright (c) 2026 Dillon Mulroy; see `LICENSE` in this directory
- Tests: the upstream `*.test.ts` for each vendored rule live in `test/lint/anti-slop/rules/`

## Vendored rules (12)

`no-chained-type-assertions`, `no-conditional-empty-object-spread`, `no-known-value-widening`,
`no-module-mocking`, `no-object-parameters`, `no-reflect-apply`, `no-reflect-get`, `no-runtime-typeof`,
`no-shape-in-symbol-names`, `no-unknown-type-aliases`, `no-unsafe-dictionary-type`, `no-widen-then-assert`.

They are registered in the `standards` plugin (`src/lint/index.ts`) under their upstream names.

Shared helpers they need: `dictionary-types`, `function-parameters`, `lexical-type-parameters`,
`reflect-method`, `scope`, `type-alias-resolution`.

## Not vendored

`no-unknown-parameters`, `no-unknown-returns`, `require-safety-comment-for-type-assertion` (excluded by
choice), `no-array-filter-map`, `no-reduce-accumulator-copy`, `require-readable-spacing` and the `effect`
rules (not part of the adopted set), and the `array-method` helper only those use.

## Local changes

- Relative import specifiers drop the `.ts` extension (this repo's tsconfig does not enable
  `allowImportingTsExtensions`; the build rewrites extensionless specifiers to `.js`).
- Tests import the rule from this directory and `test/lint/tester` (which wires vitest's
  `describe`/`it` into `RuleTester`).

- Tests added beyond upstream's to cover every branch (this repo requires 100% coverage of new files).
- Unreachable code removed so that coverage can reach 100%; behavior is unchanged:
  - Handling of `ParenthesizedExpression`/`TSParenthesizedType`, which oxlint's JS plugin AST never
    contains (parentheses are not preserved), in `no-chained-type-assertions`,
    `no-conditional-empty-object-spread`, `no-object-parameters`, `no-unknown-type-aliases`,
    `no-widen-then-assert` and `function-parameters`.
  - Fallbacks that cannot run: `definition === undefined` after a `defs.length === 1` check, the
    `environment === null` paths (Program always runs first), a `return` with no enclosing function,
    a reference absent from every scope, `visitorKeys[type] ?? []`, `typeArguments === undefined`
    or empty, a non-generic alias's null substitutions, and `enclosingTypeScope`'s no-Program case.
  - `isPopulatedObjectExpression`, which nothing imported.

## Ownership

This code is now maintained here. It is linted like any other source and will be modified locally to
house style (layout, naming, `let`, file order and the standards rules), so it will diverge from
upstream. Changes are not tracked file by file; to pick up an upstream fix, compare against the commit
above and port it by hand.
