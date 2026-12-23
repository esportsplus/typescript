# @esportsplus/typescript

TypeScript compiler plugin framework with coordinated AST transformations, import management, and build tool integration.

## Install

```bash
pnpm add @esportsplus/typescript
```

## Overview

Extends the TypeScript compiler with a plugin architecture for custom AST transformations. Every plugin analyses the same type-checked program and returns declarative intents (replacements, imports, prepends) against its AST; the coordinator composes them in one pass.

**Key features:**
- Multi-plugin composition on one program: nested replacements from different plugins compose, no second program per stage
- Declarative import management (add/remove specifiers, namespace imports)
- Vite plugin for dev/build integration
- CLI wrapper for `tsc` with automatic plugin detection
- Language service caching for incremental compilation
- `analyze` throw-safety analysis on the `tsc` passthrough and over LSP
- `esportsplus-test-audit`: ranks vitest tests by redundant coverage (measured per test) and static smells

## Usage

### Plugin

```typescript
import type { Plugin } from '@esportsplus/typescript/compiler';

let plugin: Plugin = {
    // Optional: skip files that don't contain these strings
    patterns: ['myFunction'],

    transform({ checker, code, sourceFile, shared }) {
        // Return declarative transformation intents
        return {
            imports: [
                { package: 'my-lib', add: ['helper'], remove: ['deprecated'] }
            ],
            prepend: [
                'let __cache = new Map();'
            ],
            replacements: [
                {
                    node: someAstNode,
                    // text(node): the node's source with every nested replacement applied
                    generate: (sf, text) => `transformed(${text(someAstNode)})`
                }
            ]
        };
    }
};
```

### Vite

```typescript
import { plugin } from '@esportsplus/typescript/compiler';

export default defineConfig({
    plugins: [
        plugin.vite({
            name: 'my-transforms',
            plugins: [myPlugin]
        })
    ]
});
```

The returned plugin's `transform` is the object form (`{ filter, handler }`): Rolldown applies `filter` natively (`.[cm]?[tj]sx?` ids, excluding `node_modules` and `\0` virtual modules), so other modules never call into JavaScript. A wrapper that delegates to it calls `transform.handler.call(this, code, id)`, passing on its transform context.

- **Build cache.** During `vite build`, results are cached by host `name`, root, module id and content hash, process-wide, so every instance of a host (from one factory or from a fresh `plugin.vite(...)` call per instance) shares them and a nested build (a worker bundle re-transforming the main graph's modules) costs a hash per module. Serving never caches; HMR invalidation covers that path.
- **Persistent build cache.** `vite build` keeps results across builds under `node_modules/.cache/@esportsplus/typescript/transform/`, one pack per host (or merged hosts) and root, written when the outermost build closes. A module is reused when its text and the content of every dependency its compile tracked are unchanged and the host's identity matches: host and plugin names, this package's build, the `typescript` version, the lockfile and every config of the tsconfig's `extends` chain. A reused module is not transformed and the language service is not asked, so a transform must put everything it produces in its result: code, `dependencies`, and the virtual modules and warnings below. A compile that touches `shared` is never kept. An unreadable pack is replaced; `ESPORTSPLUS_TRANSFORM_CACHE=0` disables the cache.
- **Virtual modules.** A transform result may carry `modules: Map<id, code>`, virtual modules its output imports (`import('virtual:my-plugin/…')`; ids start with `virtual:`). The host resolves and loads them, keeps them with a reused result, drops a module's ones when it is compiled again or changes, and invalidates them on HMR with it.
- **Warnings.** A transform result may carry `warnings: { message, position? }[]`, `position` being an offset into the original source (`node.getStart(sourceFile)`). The host reports them through Rollup's `this.warn` as `file:line:column message` (also as `id` and `loc`) every time it answers the module: compiled, reused from either cache, and on every transform while serving; a merged group's compiling host reports for all of it. A plugin that warns by itself instead would go quiet on reused modules. A wrapper calling `transform.handler` must pass its own `this` (`handler.call(this, code, id)`) for them to reach Vite.
- **Merged hosts.** Adjacent `plugin.vite(...)` hosts of one project, with no other transforming plugin between them, compile each file once: every host's plugins, in plugin order, against one program and one source file. Normally the first host compiles and the later ones pass its output through. A host whose `transform` a wrapper replaced ends its group and compiles for the hosts before it, which return nothing for the file, so the wrapper's own work surrounds the compile; a file the wrapper then never compiles fails the build rather than ship uncompiled. Because every plugin sees the original source, a replacement that contains another plugin's must build its text with `text(node)`, never `node.getText()`.
- **Nested builds.** The language service is disposed when the outermost build closes, not when a nested build does.
- **Processes.** A build runs at most two tsgo processes: one per project (every plugin analyses its program) and one parsing files outside it (a standalone source file, no project).
- **`shared` invalidation.** On a file change the host drops only the changed module's state: its cached result, the results of modules compiled against it, and the `shared` entries keyed by those modules' paths (`sourceFile.fileName`). Other `shared` entries live as long as the host.

### CLI

```bash
# Compiles with plugins from tsconfig.json
tsc
```

The CLI detects plugins in `tsconfig.json` `compilerOptions.plugins`, loads them and runs coordinated compilation. The package installs a `tsc` bin (also under the unambiguous `esportsplus-tsc` name).

After emit, the wrapper rewrites module specifiers in every emitted `.js`, `.cjs`, `.mjs`, `.d.ts`, `.d.cts` and `.d.mts` file, in one built-in pass (no `tsc-alias`, no extra process), on both the plugin and the passthrough path:

- **`paths` aliases.** A static `import`/`export … from`, `import()` or `require()` specifier matching a `compilerOptions.paths` pattern (exact or wildcard, from the whole `extends` chain, `${configDir}` substituted, relative targets resolved against `baseUrl` or, without it, the config that declares `paths`) becomes a path relative to the emitting file, naming the target's emitted location (`rootDir` mapped to `outDir`, or to `declarationDir` in declarations). Targets are tried in order; the first that resolves wins. `~/types` from `build/nested/use.d.ts` becomes `../types.js`; `~/dir` naming a directory becomes `./dir/index.js`. An alias that resolves to nothing is left as written.
- **Extensions.** Extensionless relative specifiers gain `.js` (or `/index.js`), so the output loads in Node's ESM loader; declarations get the same `.js` specifiers, which TypeScript resolves to the `.d.ts`.

Source maps are not rewritten (only specifier lengths change, within their line). Watch mode does not post-process.

## analyze

`analyze` is a static analyzer for effects TypeScript's types leave implicit. It runs a per-function summary fixpoint over the call graph — so a finding points at the *consumer*, the call site where a caller should be careful — and is organised into **channels**, each checking one class of effect:

- **`exceptions`** — calls that may throw with no `catch` on the path to a handler boundary, `@throws` under-declaration, `catch` rethrows that drop the caught error's `cause`, and swallowed errors: a `catch` (or a `.catch(…)` / `.then(_, …)` rejection handler, `noop` included) that is empty, only logs, or returns `undefined`/`null`/`false`/an empty value, around a call the channel knows can throw. Rethrowing, wrapping, returning or recording the error counts as handling it. To ignore an error on purpose, name it with a leading underscore (`catch (_ignored) {}`, `.catch((_) => {})`); a comment alone does not opt out. Carries the throw origin as related information.
- **`resources`** — acquired resources (timers, event listeners, file handles, sockets, `Disposable`s, …) that can leak: not released, transferred, or `using`-bound on every path — including throwing paths, which it derives from the `exceptions` channel's summaries.
- **`async`** — unbounded `Promise.all(…)`-style fan-out, orphaned promises whose rejections go unhandled, awaited cancellable calls that drop an `AbortSignal` the function holds, network/IPC calls (`fetch`, `node:http`/`https` requests, `net`/`tls`/`http2` connects, `WebSocket`) awaited or started in a promise executor with no timeout or `AbortSignal` in reach, and loops that `await` in a function holding an `AbortSignal` without ever checking it.
- **`loc`** — file length and line width. Each line wider than `width` characters (default `120`, a positive integer) is reported at that line, at `widthSeverity` (`"error"`, `"warn"` or `"info"`, default `"error"`; the file-length findings keep their own levels). Every character counts — code, comments and strings alike, with no exemptions; a character outside the BMP (an emoji) counts once, and a CRLF line ending does not count. A `loc.files` entry may set its own `width`; without one, its files use the top-level `width`. LOC is physical lines, as the editor numbers them. The top-level `target`, `warn` and `error` apply to TS/JS files (defaults `500`, `800` and `1000`): a file reaching `warn` gets a warning (a soft limit, refactoring recommended); one reaching `error` gets an error. `target` is the size to aim for; it only appears in the messages. All three are positive integers ordered `target <= warn < error`, checked after the defaults fill in the unset ones (so `"warn": 1200` alone fails against the default `error` of 1000); anything else fails the build with the numbers involved. `loc.files` extends the check to the non-TS files the project imports (stylesheets, shaders, …) with per-pattern thresholds:

  ```jsonc
  "loc": {
      "target": 500,
      "warn": 800,
      "error": 1000,
      "files": {
          "*.scss": { "target": 200, "warn": 300, "error": 500 },
          "*.glsl": { "warn": 200, "error": 400 }
      }
  }
  ```

  - **Patterns.** A key without glob characters or a `/` is an extension (`scss`, `.scss`, `.module.scss`). A glob without a `/` matches the file name (`*.{vert,frag}`); one with a `/` matches the path from the tsconfig's directory (`src/legacy/**/*.scss`). Globs support `*`, `**`, `?` and `{a,b}`. When several patterns match, the **last** one wins, so a narrower pattern after a broad one, or one added by an extending config, overrides it. Each value needs `warn` and `error` and may set `target` and `width`, all positive integers, with `target <= warn < error`; any other shape fails the build. A file reaching `warn` gets a warning; one reaching `error` gets an error. Without a `target`, the messages name `warn` as the target.
  - **Which files.** Only files matching a pattern are checked, and only if the project reaches them: a non-TS/JS specifier in `import`/`export … from`, a side-effect import, `import('…')` with a literal argument or `new URL('…', import.meta.url)`, resolved relative to the importing file or through `compilerOptions.paths`. Bare package specifiers are skipped. Vite query suffixes (`?raw`, `?url`, `?inline`, `?worker`, …) are ignored. From there, stylesheets are followed through `@import`, `@use` and `@forward` (with Sass partial `_name` and `index`/`_index` resolution; `sass:` built-ins and URLs are skipped), and GLSL through `#include "…"`. Each file is counted once, and import cycles are safe. A file nothing imports is never checked.
  - **TS/JS files** use the top-level limits unless a pattern matches them (`"*.ts": { "warn": 400, "error": 600 }`).
- **`comments`** — comment length and edit-history narration. Each kind of comment has its own line limit: `line` for a run of `//` lines with no blank line or code between them (default 3; a `//` after code on the same line is its own run), `block` for one `/* … */` block (default 3), and `jsdoc` for one `/** … */` block (default 12). JSDoc gets more room because its shape costs lines before it says anything: the `/**` and ` */` lines, a description, and a line per `@param` (`max-params` allows 5) plus `@returns`/`@throws`, so 12 fits a documented five-parameter function and still flags a JSDoc that has turned into an essay. Each limit is a positive integer, and a finding names the kind and its limit. Separately, every comment is checked for phrases that narrate its edit history instead of describing the code as it is (`used to`, `previously`, `switched from`, `no longer needed`, `v2 failed`, `moved here`, …); each such comment is reported, to be removed or moved to the commit message. The shebang, triple-slash directives, and `@ts-`, `eslint-disable`/`-enable` and `oxlint-disable`/`-enable` pragmas are not counted. Comments are found by the TypeScript scanner, so `//` and `/*` inside strings, templates, regexes and JSX text are not comments.
- **`complexity`** — cognitive complexity per function, following the [SonarSource specification](https://www.sonarsource.com/docs/CognitiveComplexity.pdf). A function scores +1 for each `if`, `else if`, `else`, ternary, `switch` (not per `case`), loop, `catch`, labelled `break`/`continue`, each run of like logical operators (`a && b && c || d` is +2; `!` and calls end a run), and each direct recursive call (a call to the function's own name, or `this.<name>(…)` in a method; matched by name, so a shadowing binding can miscount). `if`, ternaries, `switch`, loops and `catch` also add their nesting depth; `else if`, `else` and `try`/`finally` do not nest. A function is reported when its score is above `cognitive` (default `21`, so 22 and over). **Each function is scored separately, as `cccc` and ESLint's code-path rules do**: a nested function or callback is its own function, never added to its parent's score, but it starts one nesting level below the structure it sits in, so its branches cost what the specification says they cost — they are just charged to the function that holds them.
- **`crap`** — the C.R.A.P. score per function, `complexity² × (1 − coverage)³ + complexity`, from the Istanbul `coverage-final.json` your test run writes (Vitest: `coverage.provider: "v8"` with the `json` reporter). `complexity` is McCabe's cyclomatic complexity as ESLint/oxlint's classic `complexity` rule counts it: 1, plus each `if`, ternary, loop, `catch`, non-default `case`, `&&`/`||`/`??`, logical assignment, `?.`, and default value (parameter or destructuring). `coverage` is the function's statement coverage: each statement counts toward the innermost function holding its start, so a callback's statements are its own; a function with no statements counts as covered when it ran. A function is reported when its score is above `max` (default `24`, so 25 and over: an untested function with complexity 5, or a 50%-covered one with complexity 9). A file the report does not list is outside the coverage scope and is not scored, so give the coverage run an `include` that lists every source (`coverage.include: ["src/**"]`) to score untested files at 0%. When the report is missing or unreadable, the channel emits one finding on the tsconfig — CRAP was not checked, with the path — instead of passing silently. A missing report is a warning (its own severity is `warn`), so a build that did not run the tests with coverage still passes but says so; an unreadable report is at the channel's severity. Scored findings are at the channel's severity. Run the tests with coverage before `tsc`; a report older than the sources maps statements to the wrong functions. It is its own channel rather than a `complexity` option because it needs a coverage run that the cognitive check does not, and so can be enabled, and gated, on its own.
- **`duplicates`** — redundant code. Every function body, and every other block, of at least `min` statements (counted recursively; default 6) is fingerprinted by hashing its syntax tree with identifiers numbered by first appearance and literals reduced to their kind, so a renamed copy with different values still matches while `a + a` and `a + b` do not. Comments are ignored. Each clone group is reported once, at its first copy (by file, then position), with every other copy as related information; blocks inside a reported copy are not reported again. The default skips getters, guards and one-liners, and the two-to-five-statement arrange/act/assert shapes that test cases differing only in their inputs collapse to.
- **`deadcode`** — dead code, from the project's own import graph (it replaces knip). Entry points are the `package.json` `exports` (every condition and subpath; a `*` pattern takes every source under the directory before its `*`), `main`, `types`/`typings` and `bin` targets, plus the files package.json scripts run with `node <file>` (`-e`/`-p` evaluate code instead and are skipped), what the HTML pages in the tsconfig's directory load (`<script src>` and the imports of inline scripts, as Vite takes an app's entries) and the relative `jsPlugins` of the project's oxlint configs (resolved against the config). A target under `outDir` or `declarationDir` maps back to the source at the same path under `rootDir` (TypeScript's default: the tsconfig's directory); when the tsconfig's `rootDir` is wider than the build's (a `.dev` config that also takes in `test/`), the shallowest non-test source ending in the same relative path stands in. A target outside the program (a `bin/` script) is read, and its relative `import`/`import()`/`require()` specifiers are followed one level, as targets themselves. Tests are consumers: files under a top-level `test/`, `tests/`, `bench/`, `benchmark(s)/` directory or any `__tests__/`, `*.test.*`/`*.spec.*`/`*.bench.*` files, and root `*.config.*` files (vitest, vite). Their imports count; they are never reported. It reports:
  - **unused exports** — an export no other reached file imports. Imports are followed through `export { x } from`, `export * from` (by name, never `default`) and `export * as ns from`; a namespace import counts only the members it reads (`ns.x`, `ns.T`) unless the namespace escapes as a value; `import()`, `require()`, `import x = require()` and `import('…')` types take every export. Entry points export everything. List a deliberate one as `"file#export"` (relative to the tsconfig) in `ignore`: `"deadcode": { "ignore": ["src/guard/adapter.ts#ModifierFlags"] }` (an explicit re-export that settles an `export *` name collision is one). A bare `"file"` entry makes that file an entry point, for code loaded outside the import graph (a setup file named by a computed URL).
  - **unused files** — a non-test source reachable from no entry point or test. Its own imports count for nothing, and its exports are not reported separately.
  - **unused dependencies** — a `dependencies` or `peerDependencies` entry nothing uses, anchored at its key. A package is used when a project file, or a script a target names, imports it (`pkg`, `pkg/sub`, `@scope/pkg`) or `/// <reference types>` names it; when a stylesheet a module imports or package.json exports loads it (`@use`/`@import`/`@forward`); when a project file locates it with a string literal through `require.resolve('pkg/…')`, `import.meta.resolve('pkg/…')` or `createRequire(…).resolve('pkg/…')`; when an oxlint config of the project loads it as a JS plugin (a bare `jsPlugins` entry, string or `{ "specifier" }`, in the config the [`tsc` lint](#lint-in-the-tsc-build) picks, the root `oxlintrc.json` or `.oxlintrc.json`, or a config they extend inside the project, outside `node_modules`); `@types/x` when `x` is used (`@types/scope__pkg` for `@scope/pkg`), `@types/node` by any Node built-in, and any name in `compilerOptions.types`. A script uses a dependency by running one of the commands its installed `package.json` `bin` declares, as the first word of a command (after `VAR=value` assignments, `npx`/`pnpx`/`bunx` and `pnpm`/`yarn`/`npm`/`bun` `exec`/`dlx`/`x`). `devDependencies` are not checked. List a deliberate one, such as a peer another tool looks up by name, as `"package.json#name"` in `ignore`.

  Without a readable `package.json` beside the tsconfig there are no entry points, and the channel reports nothing.
- **`package`** — the project's `package.json` against the packaging standard, each finding at the offending key: `"type": "module"`; no CommonJS `main` (`.cjs`); with a `build` script, `prepare` runs it (`pnpm build`, `npm run build`, … as one of its commands); each object entry of `exports` (or the map itself, when its keys are conditions) has `types` and `default` (or `import`). A `"private": true` package is never installed by another, so it needs no `prepare`. Without a `package.json` it reports nothing.
- **`styles`** — CSS performance rules over the stylesheets the project imports (`.css`, `.scss`, `.sass`, `.less`; discovered as `loc.files` discovers them, through `@import`/`@use`/`@forward`). Comments, strings and `url()` bodies are ignored; Sass/Less `//` comments, `#{…}`/`@{…}` interpolation and the indented `.sass` syntax are understood. It reports, at the offending token:
  - `transition`/`transition-property` (prefixed too) naming `top`, `left`, `right`, `bottom`, `width` or `height`, and those properties inside `@keyframes`: animate `transform`/`opacity` instead;
  - `will-change` other than `transform`, `opacity` or `auto`;
  - `backdrop-filter` on an element that scrolls (`overflow: auto`/`scroll`) and is not `position: fixed` or `sticky`, both read from the rule and those it is nested in through `&:hover`/`&.x` or `@media`/`@supports`/`@container`/`@layer`;
  - `100vh`: use `100dvh`;
  - with `zIndex: number[]` set, a literal `z-index` integer not on that scale (variables and custom properties are how a scale is named, and are not checked).

Only channels you configure run; a channel is otherwise off. It rides the `tsc` passthrough (build/CI), and ships an LSP server so editors can render the same findings.

### Enable

Add a top-level `tsc-guard` key to `tsconfig.json` (a sibling of `compilerOptions`). Analysis is always whole-project and covers every file the tsconfig includes, minus its `exclude` patterns. Its only root keys are the channel names — `exceptions`, `resources`, `async`, `loc`, `comments`, `complexity`, `crap`, and `duplicates` — with no `channels` wrapper. An absent channel is off; a present channel with no `severity` is `error`. Consequently, a bare `"tsc-guard": {}` analyzes nothing: the minimum useful config is the three-line per-channel shape below.

The `.dev` presets deliberately analyze `test/**` and `bench/**` along with `src/**`: analyze is cheap enough that a leak or orphaned promise in a fixture is worth reporting, so tests are not excluded.

Unlike `compilerOptions.plugins` — which `extends` **replaces** wholesale — `tsc-guard` is **deep-merged down the `extends` chain**: a shared base can carry the defaults and a package override a single channel key (e.g. `tsc-guard.exceptions.report`) without restating the rest. Set an inherited key to `null` to delete it.

`enabled`, top-level `severity`/`failOnFindings`, `presets`, `overlays`, `sinks`, `handlerBoundaries`, `entryPoints`, and the `channels` wrapper are removed; leaving one in the config fails the build with a diagnostic naming its replacement. Platform effect models (Node/DOM globals, `node:fs`, and so on) are built in, so there is nothing to select. `dispatch` is recognised on every channel.

```jsonc
{
    "compilerOptions": { /* … */ },
    "tsc-guard": {
        "exceptions": {
            "severity": "error",            // "error" reports + fails the build; "warn"/"info" report only; "off" skips
            // "consumers": uncaught calls only, when the throwing callee is in another PACKAGE.
            // "cross-module": like "consumers" but the boundary is the FILE.
            // "all": throws AND every uncaught call.
            "report": "cross-module"         // "consumers" | "cross-module" | "all"
        },
        "resources": { "severity": "error" },
        "async":     { "severity": "warn" },
        "loc":       { "target": 500, "warn": 800, "error": 1000, "width": 120 },  // the defaults
        "comments":  { "line": 3, "block": 3, "jsdoc": 12 },                    // the defaults
        "complexity": { "cognitive": 21 },   // reports functions scoring above 21
        "crap": {
            "max": 24,                       // reports functions scoring above 24
            "coverage": "coverage/coverage-final.json"   // relative to this tsconfig
        },
        "duplicates": { "min": 6 },          // clones of 6+ statements; a positive integer
        "deadcode": { "ignore": ["src/a.ts#reExported"] },   // "file#export" pairs to keep
        "package": { "severity": "error" },  // no options of its own
        "styles": { "zIndex": [0, 10, 100, 1000] }     // optional; without it z-index is not checked
    }
}
```

Each channel's `severity` is `"error"`, `"warn"`, `"info"`, or `"off"` — `error` reports and fails the build; `warn`/`info` report without gating (a `warn` squiggle vs a subtler `info` one in the editor); `off` skips the channel. A finding can carry its own lower level, and the channel's `severity` caps it: `loc`'s `warn` finding stays a warning under `"error"`, and `"loc": { "severity": "warn" }` turns its `error` finding into a warning too. The remaining channel options are `exceptions.report` (`"consumers"` | `"cross-module"` | `"all"`, default `"consumers"`), `comments.line`/`comments.block`/`comments.jsdoc` (positive integers, defaults `3`/`3`/`12`), `loc.target`/`loc.warn`/`loc.error`/`loc.width`/`loc.widthSeverity` and `loc.files` (above), `complexity.cognitive` (a non-negative integer, default `21`), and `crap.max` (a non-negative number, default `24`) with `crap.coverage` (a path relative to the tsconfig, default `"coverage/coverage-final.json"`), and `duplicates.min` (a positive integer, default `6`). Everything else is inferred from the code and unconditional: the exceptions channel traces third-party throws from the installed `.js` and flags the catch-`{ cause }` smell and swallowed errors; the resources channel infers ownership by tracing releases/transfers and reports any resource that escapes somewhere untrackable; the async channel flags orphaned promises, dropped `AbortSignal`s, network calls with no deadline, loops that ignore a held `AbortSignal`, and `Promise.all`/`race`/… over a **dynamically-sized** input (a statically-sized array literal or fixed tuple is always fine). A deadline is anything that bounds the call: a `signal` or `timeout` option, an options value whose type could carry one, a `setTimeout` race in the promise executor, or a signal the function receives from its caller (then the dropped-signal check applies instead).

### CLI / build

The `tsc` wrapper checks each project once: it opens one API program, runs analyze and gathers the compiler's diagnostics from it, then emits with `tsc.js --noCheck` (a project with transformer plugins first transforms its files and checks the transformed program). `tsc.js` checks on its own only when the invocation is something the API program cannot honor: no tsconfig, informational flags, `--watch`, or compiler flags on the command line. Findings print to stderr.

Analyze's findings are cached under `node_modules/.cache/@esportsplus/typescript/guard/`, one entry per tsconfig, keyed by every file the program reads, every path `loc.files` and `styles` discovery probed (so editing, adding or deleting an imported stylesheet or shader re-runs it), the `package.json`, `bin` scripts and installed dependency manifests `deadcode` and `package` read, the guard config, the `crap` channel's coverage report, the lockfile and this package's own build; any change re-runs the whole analysis, an unchanged project costs a hash. `ESPORTSPLUS_ANALYZE_CACHE=0` disables the cache. The type diagnostics (of a project without transformer plugins) and the lint keep their last pass the same way under `checks/`, so an unchanged project that passed is not checked again and its lint warnings are reprinted: they are keyed by the same files, the `package.json` above each, the tool versions and, for the lint, its configs, ignore files and every lintable file under the linted paths. Failures are never kept, nor is a pass whose inputs changed while the build ran; `ESPORTSPLUS_CHECK_CACHE=0` disables it. `ESPORTSPLUS_TIMINGS=1` prints how long each phase took (open, analyze per channel, transform, diagnostics, emit, lint).

The wrapper exits non-zero (`1`) when any finding is at error level (its own level, capped by its channel's `severity`); `warn` channels never fail the build. A rejected or removed config key is a hard error and also exits `1`. A build that passes then runs oxlint, which fails it on any error-level violation (see [Lint in the `tsc` build](#lint-in-the-tsc-build)).

```bash
tsc   # compiles, reports analyze findings, then lints
```

### Editor (LSP)

The package ships a standalone language server (`esportsplus-tsc-lsp` bin, or the `@esportsplus/typescript/lsp` export) that publishes analyze findings over LSP. It runs as a *second* server **beside** the TypeScript language server — it is not a tsserver plugin — and the editor merges both diagnostic streams; each finding's squiggle color comes from its level, capped by its channel's `severity`. Analysis runs against saved files on open and save. Beyond diagnostics it serves **hovers** (the finding plus its origin→boundary chain) and **quick-fixes** — `void`/`await` an orphaned promise, forward an `AbortSignal`, rethrow from a `catch` that only logs, or fix a leaked handle by converting it to `using` or wrapping the region in `try/finally`.

Wiring it up:

- **Config-driven LSP editors** (Neovim, Emacs, Helix, Zed, Sublime LSP): register `esportsplus-tsc-lsp` as an additional server for `typescript`/`typescriptreact`. It attaches to the same buffers as the TypeScript server; no tsconfig change.
- **VS Code**: install the client extension under [`editor/vscode`](editor/vscode) — it resolves and spawns the server from the workspace's own install.

```typescript
import { startServer } from '@esportsplus/typescript/lsp';

startServer(); // stdio LSP server
```

### Accepted false negatives

- A library function that returns a resource the caller must release (for example, `db.connect()` → `.close()`) is not modeled unless it is in the built-in table.
- Third-party throws are derived by syntactically reading installed `.js`; cross-file/transitive throws beyond a small depth, dynamically dispatched calls, and non-standard export shapes are missed (optimistically, without false positives).
- Backing `.js` files that are minified or larger than 512 KiB are skipped.
- A swallowing rejection handler is only checked on a chain that starts at a call (`load().catch(() => {})`); a promise held in a variable or property (`p.catch(() => {})`) is not traced back to its producer.
- A bare `"tsc-guard": {}` is inert.

## Test audit

`esportsplus-test-audit` ranks a vitest suite's tests by how little each one adds, so you can delete or rewrite the weakest ones. It only reports and never deletes a test. Run it from the project root (the directory holding the vitest config); `vitest` (≥ 5.1) must be installed there.

```bash
npx esportsplus-test-audit                 # every test file
npx esportsplus-test-audit test/guard      # vitest file filters
npx esportsplus-test-audit --json          # machine-readable report
npx esportsplus-test-audit --fail-on 50    # CI: exit 1 when any test scores 50 or more
npx esportsplus-test-audit --static        # smells only; runs nothing
```

Options: `--fail-on <score>`, `--json`, `--no-cache`, `--root <dir>`, `--static`, `--top <n>`, `--help`. Exit codes: `0` report printed, `1` a test reached `--fail-on`, `2` bad arguments or an error (failing tests do not change the exit code; the summary counts them).

**Redundancy (measured).** The audit runs the suite once through vitest with a setup file that reads V8 block coverage around every single test case (`node:inspector` `Profiler.takePreciseCoverage` in `beforeEach`/`afterEach`); vitest has no per-test coverage of its own. Subprocesses a test spawns are covered too: each test gets its own `NODE_V8_COVERAGE` directory. A coverage unit is a V8 block: a function, a branch, or the code after an early exit, in any project file outside `node_modules` that is not a test file. Per test it computes the units covered and the units no other test covers (`unique`):

- **`redundant`**: no unique coverage; every unit it runs, some other test runs too.
- **`set-cover-drop`**: left out of a runtime-weighted greedy set cover (cost = the test's duration) of every covered unit, i.e. the tests you can delete without losing a single covered block. The summary sums their runtime as the time saved.

Coverage only says what a test *runs*, never what it *checks*: a redundant test that pins a value no other test pins is still worth keeping. Treat the list as candidates to review against the deletion audit, not a delete list. Work done in `beforeAll`/`afterAll` or at import belongs to no single test and is not counted; the audit runs with `maxConcurrency: 1` and `retry: 0` so concurrent tests do not blur their attribution. Failed and skipped tests are left out of the redundancy analysis.

**Smells (static).** Each `it`/`test` call site (`.each`, `.skip`, `.todo`, `test.extend` aliases, and skips inherited from `describe.skip` included) is read with the TypeScript 7 parser, following calls into the file's own helper functions:

| Reason | Flags a test that… |
|--------|---------------------|
| `no-assertions` | calls no `expect`/`assert` (directly or through a local helper) |
| `existence-only` | asserts only existence or shape: `toBeDefined`, `toBeTruthy`/`toBeFalsy`, `toHaveLength`, `toBeInstanceOf`, `not.toBeNull`, `not.toThrow`, bare `toThrow()`, … |
| `source-text` | asserts on the subject's own source: a `readFileSync` of a `src` path or a `?raw` import |
| `exact-output` | snapshots, or `toBe`/`toEqual` against multi-line exact text |
| `owned-mock` | runs under `vi.mock`/`vi.doMock` of a module the project owns (a relative, `~/`, `@/` or `#` specifier) |
| `sleep` | waits a fixed time (`setTimeout(…, n)`, `sleep(n)`, `delay(n)`) outside a polling loop and without fake timers |
| `skipped` / `todo` | is skipped, or a placeholder |
| `duplicate` | has a body identical to another test's, layout aside (the `duplicates` channel's fingerprint, names and literals kept) |

**Score and ranking.** A test's score (0–100) sums its reasons' weights: `no-assertions` 50, `source-text` 40, `duplicate` and `existence-only` 30, `redundant` and `skipped` 25, `exact-output` and `set-cover-drop` 20, `owned-mock` and `sleep` 15, `todo` 10. Findings sort by score, then by unique coverage (least first), then by runtime (slowest first). Text output prints one line per flagged test (`score  file:line  name  runtime  [reasons]`), then the summary: tests, flagged, redundant candidates, the set-cover drop and the time it saves, and how long the audit took.

**Cache.** Per-test coverage is cached per test file under `node_modules/.cache/@esportsplus/typescript/test-audit`, keyed by the test file, the lockfile, and the content of every script its tests ran; a file reruns when any of them changes. Data a test reads at runtime (a JSON fixture) is not part of the key, so pass `--no-cache` after changing one. Files with a failing test are never cached.

## API

### `@esportsplus/typescript`

| Export | Description |
|---|---|
| `ts` | The vended compiler API: `typescript/ast` and `typescript/sync` as one namespace, so consumer packages pin no `typescript` of their own |

### `@esportsplus/typescript/compiler`

| Export | Description |
|---|---|
| `ast` | AST utilities — expression names, property paths, node testing |
| `checker` | `checker.cached(checker, program?)`: memoizing checker proxy, one cache per program; type-keyed queries (`isArrayType`, `isTupleType`, `getPropertyOfType`, `getNonNullableType`, `getBaseConstraintOfType`, `getSignaturesOfType`, `getTypeArguments`, `isTypeAssignableTo`) are keyed by `type.id`, stable within a snapshot; `getSymbolAtLocation(nodes[])` / `getTypeAtLocation(nodes[])` send only cache misses. `coordinator.transform` already hands plugins this proxy as `ctx.checker` |
| `code` | Template literal code generation with escaping |
| `coordinator` | Multi-plugin transformation orchestrator |
| `imports` | Import detection and modification (WeakMap cached) |
| `plugin` | Built-in plugins (`tsc`, `vite`) |
| `uid` | Unique identifier generation |

### `@esportsplus/typescript/lsp`

| Export | Description |
|---|---|
| `startServer` | Start the stdio analyze LSP server |
| `createServer` | Wire the server onto an existing JSON-RPC connection |
| `AnalyzeWorkspace` | Long-lived native session that re-runs the analysis |

### Types

```typescript
type Plugin = {
    name?: string;                     // names the plugin in coordinator errors
    patterns?: string[];               // tested against the original source
    transform: (ctx: TransformContext) => TransformResult;
};

type TransformContext = {
    checker: Checker;                  // memoized per program (checker.cached), shared by every plugin
    code: string;                      // the original source, for every plugin
    program: Program;
    shared: SharedContext;
    sourceFile: SourceFile;            // the original AST, for every plugin
};

type TransformResult = {
    dependencies?: string[];
    imports?: ImportIntent[];
    prepend?: Prepend[];               // string | ((text: (node: Node) => string) => string)
    replacements?: ReplacementIntent[];
};

type ImportIntent = {
    add?: string[];
    namespace?: string;
    package: string;
    remove?: string[];
};

type ReplacementIntent = {
    generate: (sourceFile: SourceFile, text: (node: Node) => string) => string;
    node: Node;
};
```

**Composition.** All plugins' replacements are placed by range against the original source and applied in one generation. A replacement inside another nests: the outer intent's `text(node)` returns `node`'s source with every replacement inside it (from any plugin, or the same plugin's other intents) already applied, so any expression a generator copies into its output must be read with `text()`, not `node.getText()` (which returns the original source and drops nested replacements). On two equal ranges the ancestor node, then the later plugin, is outer. Ranges that overlap without nesting fail the transform naming both plugins. **Order is a contract:** (1) every plugin's `transform()` runs on the original program; (2) all replacements compose in one generation, running every `generate()`; (3) then, plugin by plugin, its `prepend` entries are inserted after the opening imports and its `imports` intents applied. A `prepend` entry may be a function: it is called in step 3 with the same `text()` helper, so it can read sources other plugins rewrote and anything this plugin's generators recorded (hoisted handlers, template factories). Plain strings work as before. There is no staged second program: a later plugin never sees an earlier plugin's output.

## Shared Config

Importable base tsconfig files, one per target:

```json
{ "extends": "@esportsplus/typescript/tsconfig.browser.json" }
{ "extends": "@esportsplus/typescript/tsconfig.node.json" }
{ "extends": "@esportsplus/typescript/tsconfig.package.json" }
```

Each target also ships a `.dev` variant that extends its build config, sets `noEmit` with `rootDir` at the config dir, and widens `include` to the whole repo (`src`, `test`, `bench`, `*.config.ts`) — for editor and full-typecheck passes over everything, not just the emitted sources:

```json
{ "extends": "@esportsplus/typescript/tsconfig.browser.dev.json" }
{ "extends": "@esportsplus/typescript/tsconfig.node.dev.json" }
{ "extends": "@esportsplus/typescript/tsconfig.package.dev.json" }
```

Every target extends `tsconfig.base.json`, whose `tsc-guard` enables every channel and writes each option out, so the defaults are visible: `comments` `3`/`3`/`12`, `complexity.cognitive` `21`, `crap.max` `24` against `coverage/coverage-final.json`, `duplicates.min` `6`, and `loc` `500`/`800`/`1000` with `width` `120`. `exceptions`, `resources`, `duplicates`, `deadcode` and `package` are at `error`, `async` at `info`, and the size and style channels (`loc`, `comments`, `complexity`, `crap`, `styles`) at `warn`: they report without failing the build. Raise one with its `severity`, as this repository does for `loc` and `styles`. A project that does not run its tests with coverage before `tsc` gets the `crap` not-checked warning; set `"crap": null` to drop the channel.

`tsconfig.package.dev.json` additionally sets `tsc-guard` to `warn` for `exceptions` and `resources`, so the analyzer reports over your sources during development without failing the typecheck.

### Lint

`oxlintrc.json` is the shared [oxlint](https://oxc.rs/docs/guide/usage/linter) config. Rules that catch a likely bug are errors. Style, size and cast rules are warnings, which report without failing the build: `sort-imports`, `sort-keys`, `prefer-let/prefer-let`, the `@stylistic` rules, the size limits, `no-unsafe-type-assertion`, and these `standards` rules: `cached-length`, `error-prefix`, `function-style`, `named-barrels`, `file-order`, `let-style`, `no-chained-type-assertions`, `no-known-value-widening`, `no-nested-functions`, `no-param-destructuring`, `no-runtime-typeof`, `no-shape-in-symbol-names`, `no-unsafe-dictionary-type` and `regex-at-module-level`. The rules:

- **Correctness**: the whole correctness category, plus `no-unused-vars`, which also catches unused `catch` bindings and variables that are written but never read, both of which `noUnusedLocals`/`noUnusedParameters` miss. `standards/no-unused-expressions` replaces the core rule. Off, since they flag deliberate code: `no-control-regex`, `unicorn/no-new-array` (typed preallocation; an untyped `new Array(n)` is still caught as an unsafe `any`) and `unicorn/no-useless-spread` (a copy taken so a loop can change what it walks).
- **House style**: `sort-imports` (members within braces) and `sort-keys`.
- **Size limits**: `complexity` (21, classic cyclomatic), `max-depth` (4), `max-params` (5), `max-nested-callbacks` (4) and `max-lines-per-function` (100, blank lines and comments not counted).
- **Type-aware TypeScript** (tsgo-backed through `oxlint-tsgolint`): `await-thenable`, `no-floating-promises` (thenables included, via `checkThenables`), `no-misused-promises`, `no-explicit-any` and the `no-unsafe-*` family (`argument`, `assignment`, `call`, `declaration-merging`, `enum-assignment`, `enum-comparison`, `function-type`, `member-access`, `return`, `type-assertion`, `unary-minus`).
- **Layout** (ESLint plugins through oxlint's JS plugin support): `prefer-let/prefer-let` (`let` for locals, `const` only at module level; core `prefer-const` is off), `@stylistic/brace-style` (`stroustrup`: `else`/`catch` on their own line; one-line blocks are allowed) and `@stylistic/padding-line-between-statements` (a blank line after every block).
- **Coding standards**, the `standards` JS plugin this package ships (source in `src/lint/`, loaded from the compiled `build/lint/index.js`). An asterisk marks rules with an autofix:
  - `error-prefix`\*: an `Error` message starts with `<nearest package.json name>: `, or `${PACKAGE_NAME}: `.
  - `file-order`: top-level sections run imports, types, constants/variables, internal functions, exported functions/classes, then the export statement; the first section out of order is reported. Two blank lines between sections are autofixed.
  - `let-style`\*: consecutive `let`s are one comma-separated `let` with continuation names aligned to the first; `const` is one per statement with a blank line between.
  - `cached-length`\*: an index `for` loop caches `.length` (`let i = 0, n = arr.length; i < n`). The fix applies only when the loop body cannot change the array: no calls, `await`, `new` or writes to it.
  - `function-style`\*: internal functions are `function` declarations, exported functions `const` arrows. The fix is skipped where it could change behavior: generators, overloads, `this`/`arguments`, or a call before the declaration.
  - `no-nested-functions`: no named functions or multi-statement local arrows inside a function, except closures that are returned or passed and 1-2 line wrappers.
  - `no-param-destructuring`: no destructured parameters outside tests.
  - `regex-at-module-level`: a regex literal inside a function moves to a module-level constant.
  - `named-barrels`: no `export *` in an `index` barrel (`export * as name` is allowed).
  - `no-unused-expressions`: an expression statement does something, as the core rule, except that a property read (`state.count;`) is allowed: in an effect it subscribes to the value. A method named but not called (`list.clear;`) is still reported by `typescript/unbound-method`.
  - `no-fixed-sleep` (tests): no `await` of a literal-delay `setTimeout`/`sleep`/`delay` or `new Promise(r => setTimeout(r, N))`; wait on the condition.
  - `no-existence-only-assertion` (tests): a test whose assertions are all `toBeDefined`/`toBeTruthy`/`not.toBeUndefined`/`not.toBeNull`. A comparison subject such as `expect(a === b).toBeTruthy()` counts as a real assertion.
  - Vendored from [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) (MIT, see `src/lint/anti-slop/UPSTREAM.md`); all are syntactic, since JS plugins get no type information: `no-chained-type-assertions`, `no-conditional-empty-object-spread`, `no-known-value-widening`, `no-module-mocking`, `no-object-parameters`, `no-reflect-apply`, `no-reflect-get`, `no-runtime-typeof`, `no-shape-in-symbol-names`, `no-unknown-type-aliases`, `no-unsafe-dictionary-type` and `no-widen-then-assert`.

  Test files are `*.test.*`/`*.spec.*` and anything under a `test`, `tests` or `__tests__` directory, relative to the lint root.

It carries no file-specific overrides. This repo lints with `oxlintrc.local.json`, which is not published: it extends the shared config, raises the style, size and cast rules to errors (repeating their options, which oxlint drops when a config restates only the severity) and turns rules off for the files that predate them.

#### Lint in the `tsc` build

The `tsc` wrapper lints every build it checks: a non-watch run that has a tsconfig, the same runs the guard analyzes. It runs oxlint over the project directory (the tsconfig's directory) with `--type-aware` and `--tsconfig` set to the project's tsconfig, in its own process beside the other checks, and prints its report once the compile (and emit, unless `--noEmit`) succeeds. An error-level violation ends the build with exit code 1; warnings are reported only. A failed compile or emit ends the build with its own code, and the lint is stopped unreported. With compiler flags on the command line the lint runs after `tsc.js` instead. `oxlint`, `oxlint-tsgolint` and the JS plugins are dependencies of this package, and the wrapper runs its own copies, so a consumer installs nothing for lint.

- **Config.** The wrapper uses the first of `oxlintrc.local.json`, `.oxlintrc.json` and `oxlintrc.json` found in the project directory, and the shared `oxlintrc.json` when there is none. `oxlintrc.local.json` comes first, so a repo that publishes its own `oxlintrc.json` (like this one) lints with its unpublished overrides. A local config that does not `extends` the shared config, directly or through another config it extends, gets a warning, since the shared rules would not apply. The config is still used.
- **Ignored paths.** `**/node_modules/**`, the `outDir` (default `build`; not ignored when it is the project directory or outside it) and `test/**/fixtures/**`. Fixtures are inputs that tests feed to tools, often deliberately non-compliant, so they are not linted. oxlint also skips what `.gitignore` lists.
- **Reuse.** A lint that passed on unchanged inputs is reprinted, not rerun (see the checks cache above). A project config that loads a local JS plugin is always linted, since the plugin's own imports are not tracked.
- **Skipping.** `ESPORTSPLUS_LINT=0` skips the lint. Use it as an escape hatch, for example to get a build out while violations are being fixed, not as a standing setting.
- `ESPORTSPLUS_TIMINGS=1` also times the lint.

To change a setting, create `oxlintrc.json` in the project directory, extend the shared config and override what you need. Overrides apply after the config they extend:

```jsonc
// oxlintrc.json
{
    "extends": ["./node_modules/@esportsplus/typescript/oxlintrc.json"],
    "rules": { "max-params": "off" },
    "overrides": [{ "files": ["scripts/**"], "rules": { "no-console": "off" } }]
}
```

To lint outside a build (in an editor, or with `--fix`), run oxlint with the same config: `oxlint -c oxlintrc.json --type-aware`.

No formatter is shipped: oxfmt's Prettier-compatible output conflicts with the double blank lines between file sections.

## TypeScript 7 migration

This package targets `typescript@^7`, shipped as a regular `dependencies` entry. Breaking changes for consumers:

- **`ts` is the TypeScript 7 API.** The root `ts` export is `typescript/ast` + `typescript/sync`, not the classic compiler namespace; type guards live in `typescript/ast/is`.
- **Plugin-facing types.** `TransformContext` and `ReplacementIntent` now carry `typescript/ast` + `typescript/sync` identities instead of the classic `ts` namespace types.
- **`coordinator.transform` signature.** Takes the `{ checker, program }` project pair instead of a single `ts.Program`.
- **`imports.includes` signature.** Takes the API `Checker` type, and symbol declarations are represented as NodeHandles rather than `ts.Node`.

## Scripts

```bash
pnpm build       # compile: tsc -p tsconfig.package.json, the specifier rewrite, and the overlay copy
pnpm test        # vitest run
pnpm coverage    # vitest run --coverage: per-file thresholds; writes coverage/coverage-final.json for the crap channel
pnpm lint        # oxlint, type-aware, on its own (the guard run lints too)
pnpm check       # build, then types, the guard and lint (node bin/tsc --noEmit), no tests: the pre-commit hook
pnpm precommit      # build, coverage, then types, the guard and lint: in order, stopping at the first failure
pnpm bench:run   # vitest bench --run
pnpm test:audit  # build, then rank this repo's tests (see Test audit)
```

`pnpm coverage` writes Istanbul `coverage/coverage-final.json` and `coverage-summary.json`. `vitest.config.ts` holds one threshold entry per covered `src/` file, set 2 points below its measured coverage (floored) so small swings do not fail the run; files without an entry have no threshold. Thresholds are not rewritten automatically: raise an entry by hand when its coverage improves.

`pnpm precommit` is the full check, and what the publish workflow runs. The build runs first because the tests and the `tsc` wrapper (`bin/tsc`) load `build/`; coverage runs before the guard so the `crap` channel scores fresh data. The guard runs every channel this repo's `tsconfig.json` enables, `deadcode`, `package` and `styles` included, and fails on an error-level finding. The same run then lints with `oxlintrc.local.json` (see [Lint in the `tsc` build](#lint-in-the-tsc-build)), so `verify` and `check` do not run `pnpm lint` separately.

### Pre-commit hook

`.githooks/pre-commit` runs `pnpm check` (build, types, guard and lint; tests are left to `pnpm precommit`) before every commit. `prepare` (run by `pnpm install`) builds, then `scripts/hooks.js` points git at the directory (`git config core.hooksPath .githooks`). It acts only when the working directory is the git root of this repository, so installing the package as a dependency (no `.git` of its own, or inside another repository) changes nothing. No hook manager is installed. To run it by hand: `pnpm check`; to skip it once, `git commit --no-verify`.
