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

Otherwise the files are byte-for-byte upstream, including formatting; this repo's lint skips the
directory (`oxlintrc.local.json`) so the upstream style is kept. To update, copy the files from a newer
upstream commit, reapply the changes above and bump the commit here.
