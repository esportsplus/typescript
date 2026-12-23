import { describe, expect, it } from 'vitest';

import { analyzeFixture } from '../harness';
import { configFromObject } from '~/guard/kernel/config';


type Fixture = {
    compilerOptions?: Record<string, unknown>;
    files?: Record<string, string>;
    include?: string[];
    manifest?: Record<string, unknown> | string | null;
    options?: Record<string, unknown>;
};


const DEPENDENCY_FINDING = /^package\.json:\d+ \w+\.(.+)$/;

const MANIFEST = {
    exports: { '.': { default: './build/index.js', types: './build/index.d.ts' } },
    name: 'fixture',
    type: 'module'
};


// The dependency names among `run`'s findings
function names(findings: string[]): string[] {
    return findings.map((finding) => DEPENDENCY_FINDING.exec(finding)?.[1] ?? finding);
}

// Each finding as `file#name`, `file (file)` or `package.json <field>.<name>`
function run(sources: Record<string, string>, { compilerOptions = {}, files = {}, include = ['src', 'test'], manifest = MANIFEST, options = {} }: Fixture = {}): string[] {
    let root: Record<string, string> = manifest === null ? {} : { 'package.json': typeof manifest === 'string' ? manifest : JSON.stringify(manifest, null, 4) };

    return analyzeFixture(sources, {
        channels: { deadcode: options },
        compilerOptions: { outDir: 'build', rootDir: 'src', ...compilerOptions },
        files: { ...root, ...files },
        include
    }).map(({ location, message }) => {
        let file = location.fileName.replace(/^.*\/\.fixture-guard-[^/]+\//, ''),
            dependency = /^"(.+)" is in (\w+)/.exec(message);

        if (dependency) {
            return `${file}:${location.line} ${dependency[2]}.${dependency[1]}`;
        }

        if (message.startsWith('file is not reachable')) {
            return `${file} (file)`;
        }

        return `${file}#${/^"([^"]+)"/.exec(message)?.[1] ?? 'default'}:${location.line}:${location.column}`;
    }).sort();
}


describe('deadcode — exports', () => {
    it('reports every kind of export no other file imports', () => {
        expect(run({
            'index.ts': 'export { a } from \'./lib\';\n',
            'lib.ts': [
                'export let a = 1, b = 2, { c, d: [, e] } = { c: 1, d: [1, 2] };',
                'export function f() {}',
                'export class K {}',
                'export interface I {}',
                'export type T = 1;',
                'export enum E { A }',
                'export namespace N {}',
                'export default function () {}',
                'let local = 1;',
                'export { local };',
                'export import Alias = N;'
            ].join('\n')
        })).toEqual([
            'src/lib.ts#E:6:13',
            'src/lib.ts#I:4:18',
            'src/lib.ts#K:3:14',
            'src/lib.ts#N:7:18',
            'src/lib.ts#T:5:13',
            'src/lib.ts#b:1:19',
            'src/lib.ts#c:1:28',
            'src/lib.ts#default:8:1',
            'src/lib.ts#e:1:37',
            'src/lib.ts#f:2:17',
            'src/lib.ts#local:10:10'
        ]);
    });

    it('reads default, named, type-only and renamed imports', () => {
        expect(run({
            'index.ts': 'import d, { a as x, type T } from \'./lib\';\nimport { a } from \'./lib\';\nexport let y: T = d + x + a;\n',
            'lib.ts': 'export default 1;\nexport let a = 1, b = 2;\nexport type T = number;\n'
        })).toEqual(['src/lib.ts#b:2:19']);
    });

    it('reads the members a namespace import uses', () => {
        expect(run({ 'lib.ts': 'export let x = 1, y = 2;\nexport type T = 1;\nexport type U = 2;\n' }, {
            files: { 'test/a.test.ts': 'import * as ns from \'../src/lib\';\nlet o = { ns: 1 };\nlet t: ns.T = 1;\nexport let z = [ns.x, t, o.ns];\n' }
        })).toEqual(['src/lib.ts#U:3:13', 'src/lib.ts#y:1:19']);
    });

    it('takes every export when a namespace escapes, or the module is loaded dynamically', () => {
        let lib = { 'lib.ts': 'export let x = 1;\nexport default 2;\n' };

        expect(run(lib, { files: { 'test/a.test.ts': 'import * as ns from \'../src/lib\';\nconsole.log(ns);\n' } })).toEqual([]);
        expect(run(lib, { files: { 'test/a.test.ts': 'export let m = import(`../src/lib`);\n' } })).toEqual([]);
        expect(run(lib, { files: { 'test/a.test.ts': 'export type M = typeof import(\'../src/lib\');\n' } })).toEqual([]);
    });

    it('follows `export *` by name, and whole from an entry point, but never for default', () => {
        expect(run({
            'barrel.ts': 'export * from \'./lib\';\nexport * from \'node:path\';\nexport let own = 1;\n',
            'index.ts': 'export * from \'./star\';\n',
            'lib.ts': 'export let x = 1, y = 2;\nexport default 3;\n',
            'star.ts': 'export let s = 1;\nexport default 2;\n'
        }, {
            files: { 'test/a.test.ts': 'import { x } from \'../src/barrel\';\nimport d from \'../src/barrel\';\nexport let v = [x, d];\n' }
        })).toEqual(['src/barrel.ts#own:3:12', 'src/lib.ts#default:2:1', 'src/lib.ts#y:1:19', 'src/star.ts#default:2:1']);
    });

    it('follows named and namespace re-exports', () => {
        expect(run({
            'all.ts': 'export let x = 1;\nexport default 2;\n',
            'index.ts': 'export * as all from \'./all\';\nexport { default as d, p } from \'./named\';\nexport * as ext from \'node:fs\';\nexport { join } from \'node:path\';\n',
            'mid.ts': 'export { q as r, default } from \'./named\';\n',
            'named.ts': 'export let p = 1, q = 2, unused = 3;\nexport default 4;\n'
        }, {
            files: { 'test/a.test.ts': 'import { r } from \'../src/mid\';\nexport let v = r;\n' }
        })).toEqual(['src/mid.ts#default:1:18', 'src/named.ts#unused:1:26']);
    });

    it('marks a module whole for an entry point that re-exports it under `*`', () => {
        expect(run({ 'index.ts': 'export { default } from \'./lib\';\nexport * from \'./lib\';\n', 'lib.ts': 'export let x = 1;\nexport default 2;\n' })).toEqual([]);
    });

    it('reads `export =`, `import = require` and bare side-effect imports', () => {
        expect(run({
            'cjs.ts': 'let v = 1;\nexport = v;\n',
            'index.ts': 'import \'./side\';\nimport c = require(\'./cjs\');\nimport \'node:fs\';\nexport let v = c;\n',
            'side.ts': 'export let s = 1;\n'
        })).toEqual(['src/side.ts#s:1:12']);
    });

    it('honors deadcode.ignore', () => {
        let sources = { 'index.ts': 'import \'./lib\';\n', 'lib.ts': 'export let a = 1, b = 2;\n' };

        expect(run(sources, { options: { ignore: ['./src/lib.ts#a', 'src/lib.ts#b'] } })).toEqual([]);
        expect(run(sources, { options: { ignore: ['src/lib.ts#a'] } })).toEqual(['src/lib.ts#b:1:19']);
        expect(() => configFromObject({ deadcode: { ignore: ['src/lib.ts#a#b'] } }, '/x'))
            .toThrow('deadcode.ignore must be an array of "file" or "file#export" strings');
    });

    it('takes a deadcode.ignore file as an entry point', () => {
        let sources = {
            'index.ts': 'export {};\n',
            'loaded.ts': 'import { u } from \'./util\';\nexport let x = u;\n',
            'util.ts': 'export let u = 1;\n'
        };

        expect(run(sources)).toEqual(['src/loaded.ts (file)', 'src/util.ts (file)']);
        expect(run(sources, { options: { ignore: ['./src/loaded.ts'] } })).toEqual([]);
    });

    it('says to delete a declaration its own file does not use, and to drop the export of one it does', () => {
        let messages = analyzeFixture({
            'index.ts': 'export { q } from \'./named\';\n',
            'lib.ts': 'export let unused = 1;\nexport let used = 2;\nlet listed = 3;\nexport { listed };\nexport default used + 1;\n',
            'named.ts': 'export let q = 1;\nlet r = 2;\nexport { used as s } from \'./lib\';\nexport default r;\n'
        }, {
            channels: { deadcode: {} },
            compilerOptions: { outDir: 'build', rootDir: 'src' },
            files: { 'package.json': JSON.stringify(MANIFEST) },
            include: ['src']
        }).map(({ message }) => message.slice(0, message.indexOf(', or add'))).sort();

        expect(messages).toEqual([
            '"listed" is exported but no other project file imports it; nothing in its own file uses it either; delete the declaration',
            '"s" is exported but no other project file imports it; drop the export',
            '"unused" is exported but no other project file imports it; nothing in its own file uses it either; delete the declaration',
            '"used" is exported but no other project file imports it; drop the export',
            'the default export is exported but no other project file imports it; drop the export',
            'the default export is exported but no other project file imports it; drop the export',
        ]);
    });
});

describe('deadcode — files', () => {
    it('reports unreachable files, whose imports then count for nothing', () => {
        expect(run({
            'dead.ts': 'import { z } from \'./lib\';\nexport let d = z;\n',
            'index.ts': 'export { a } from \'./lib\';\n',
            'lib.ts': 'export let a = 1, z = 2;\n'
        })).toEqual(['src/dead.ts (file)', 'src/lib.ts#z:1:19']);
    });

    it('treats tests, benchmarks and root configs as consumers it never reports', () => {
        expect(run({ 'feature/__tests__/x.ts': 'export let t = 1;\n', 'lib.test.ts': 'export let t = 1;\n', 'x.ts': 'export let used = 1;\n' }, {
            files: {
                'bench/b.ts': 'export let b = 1;\n',
                'test/helper.ts': 'export let h = 1;\n',
                'vitest.config.ts': 'import { used } from \'./src/x\';\nexport default used;\n'
            },
            include: ['src', 'test', 'bench', '*.config.ts'],
            manifest: { type: 'module' }
        })).toEqual([]);
    });

    it('reports nothing without a usable package.json', () => {
        expect(run({ 'dead.ts': 'export let d = 1;\n' }, { manifest: null })).toEqual([]);
        expect(run({ 'dead.ts': 'export let d = 1;\n' }, { manifest: '{' })).toEqual([]);
    });
});

describe('deadcode — entry points', () => {
    it('maps build outputs to sources under rootDir', () => {
        expect(run({ 'a.ts': 'export let a = 1;\n', 'b.ts': 'export let b = 1;\n', 'c.mts': 'export let c = 1;\n', 'd.ts': 'export let d = 1;\n' }, {
            compilerOptions: { declarationDir: 'types' },
            manifest: {
                exports: { './a': { default: './build/a.js' }, './b': ['./build/b.js'], './json': './build/data.json', './x': './build/missing.js' },
                main: './build/c.mjs',
                types: './types/d.d.ts'
            }
        })).toEqual([]);
    });

    it('falls back to the shallowest same-path source when rootDir is wider than the build', () => {
        expect(run({ 'index.ts': 'export let i = 1;\n', 'nested/index.ts': 'export let n = 1;\n' }, {
            compilerOptions: { rootDir: '.' },
            files: { 'test/index.ts': 'export let t = 1;\n' }
        })).toEqual(['src/nested/index.ts (file)']);
    });

    it('infers rootDir as the common source directory', () => {
        expect(run({ 'index.ts': 'export let i = 1;\n' }, { compilerOptions: { rootDir: undefined }, include: ['src'] })).toEqual([]);
    });

    it('takes every source under a subpath pattern', () => {
        expect(run({ 'other.ts': 'export let o = 1;\n', 'plugins/a.ts': 'export let a = 1;\n', 'plugins/deep/b.ts': 'export let b = 1;\n' }, {
            manifest: { exports: { './plugins/*': './build/plugins/*.js' } }
        })).toEqual(['src/other.ts (file)']);
    });

    it('follows bin scripts one level and reads the files scripts run with node', () => {
        expect(run({
            'cli.ts': 'export let cli = 1;\n',
            'direct.ts': 'export let direct = 1;\n',
            'evaluated.ts': 'export let e = 1;\n',
            'required.ts': 'export let r = 1;\n',
            'tool.ts': 'export let tool = 1;\n'
        }, {
            files: {
                'bin/run': '#!/usr/bin/env node\nawait import(\'../build/cli.js\');\nimport \'../lib/outside.js\';\nimport \'chalk\';\n',
                'lib/outside.js': 'import \'../build/evaluated.js\';\n'
            },
            manifest: {
                bin: { missing: './bin/missing', run: './bin/run' },
                main: 'src/direct.ts',
                scripts: {
                    a: 'node -r ./build/required.js build/tool.js',
                    b: 'node -e "require(\'./build/evaluated.js\') && 1"',
                    c: 'node --version',
                    d: 'echo \'x; y\' | node',
                    e: 1
                }
            }
        })).toEqual(['src/evaluated.ts (file)', 'src/required.ts (file)']);
    });
});

describe('deadcode — HTML pages', () => {
    let app = { private: true, type: 'module' };

    it('takes what a root page loads as entry points, as Vite does', () => {
        expect(run({
            'admin.ts': 'export {};\n',
            'bare.ts': 'export {};\n',
            'commented.ts': 'export {};\n',
            'index.ts': 'import \'./used\';\n',
            'inline.ts': 'export {};\n',
            'lazy.ts': 'export {};\n',
            'nested.ts': 'export {};\n',
            'used.ts': 'export {};\n'
        }, {
            files: {
                'admin.html': '<script type=module src=./src/admin.ts?v=1></script><script src=\'src/bare.ts\'></script>',
                'docs/nested.html': '<script type="module" src="/src/nested.ts"></script>',
                'index.html': '<!-- <script src="/src/commented.ts"></script> -->\n'
                    + '<script async type="module" src="/src/index.ts"></script>\n'
                    + '<script src="https://cdn.test/x.js"></script><script src="//cdn.test/y.js"></script><script src=""></script>\n'
                    + '<SCRIPT type="module">\nimport \'/src/inline.ts\';\nimport(\'./src/lazy.ts\');\n</SCRIPT>\n'
            },
            manifest: app
        })).toEqual(['src/commented.ts (file)', 'src/nested.ts (file)']);
    });

    it('counts the packages an inline script imports', () => {
        expect(names(run({ 'index.ts': 'export {};\n' }, {
            files: { 'index.html': '<script type="module">import { a } from "inline-pkg/sub"; import "/src/index.ts";</script>' },
            manifest: { ...app, dependencies: { 'inline-pkg': '1', unused: '1' } }
        }))).toEqual(['unused']);
    });
});

describe('deadcode — dependencies', () => {
    let manifest = (fields: Record<string, unknown>): Record<string, unknown> => ({ ...MANIFEST, ...fields });

    it('counts packages the stylesheets a module imports or package.json exports load', () => {
        expect(names(run({ 'index.ts': 'import \'./index.scss\';\n' }, {
            files: {
                'root.css': '@import "from-root/x.css";\n',
                'src/compiled.scss': '@use "from-compiled";\n',
                'src/index.scss': '@use "sass:math";\n@use "./partial";\n@use "from-module/x";\n@use "pkg:from-scheme";\n',
                'src/loose.scss': '@use "from-loose";\n',
                'src/partial.scss': '@forward "from-partial";\n',
                'src/parts/a/scss/index.scss': '@use "@s/from-pattern/x";\n',
                'src/themes/dark.scss': '@use "from-segment";\n'
            },
            manifest: manifest({
                dependencies: {
                    '@s/from-pattern': '1', 'from-compiled': '1', 'from-loose': '1', 'from-module': '1', 'from-outside': '1',
                    'from-partial': '1', 'from-root': '1', 'from-scheme': '1', 'from-segment': '1'
                },
                exports: {
                    '.': { default: './build/index.js', types: './build/index.d.ts' },
                    './*.scss': './build/parts/*/scss/index.scss',
                    './compiled.css': './build/compiled.css',
                    './outside.css': '../outside.css',
                    './root.css': './root.css',
                    './themes/*': './build/themes/d*.scss'
                }
            })
        }))).toEqual(['from-loose', 'from-outside']);
    });

    it('reports dependencies and peer dependencies nothing imports, at their key', () => {
        expect(run({ 'index.ts': 'import \'used/sub\';\nimport \'@scope/pkg\';\n' }, {
            manifest: manifest({ dependencies: { '@scope/pkg': '1', unused: '1', used: '1' }, peerDependencies: { peer: '1' } })
        })).toEqual(['package.json:12 dependencies.unused', 'package.json:16 peerDependencies.peer']);
    });

    it('keeps a dependency deadcode.ignore names', () => {
        let sources = { 'index.ts': 'export {};\n' },
            options = { manifest: manifest({ dependencies: { unused: '1' }, peerDependencies: { peer: '1' } }) };

        expect(run(sources, { ...options, options: { ignore: ['package.json#peer'] } })).toEqual(['package.json:11 dependencies.unused']);
        expect(run(sources, { ...options, options: { ignore: ['package.json#peer', 'package.json#unused'] } })).toEqual([]);
    });

    it('counts @types packages by the package, Node built-ins, compilerOptions.types and type references', () => {
        expect(run({ 'index.ts': '/// <reference types="refd" />\nimport \'fs\';\nimport \'@scope/pkg\';\nimport \'lib\';\n' }, {
            compilerOptions: { types: ['vitest/globals'] },
            manifest: manifest({ dependencies: { '@types/lib': '1', '@types/node': '1', '@types/scope__pkg': '1', refd: '1', vitest: '1' } })
        })).toEqual([]);
        expect(run({ 'index.ts': 'export {};\n' }, { manifest: manifest({ dependencies: { '@types/node': '1' } }) })).toEqual(['package.json:11 dependencies.@types/node']);
    });

    it('counts packages bin scripts import and whose commands scripts run', () => {
        expect(run({ 'index.ts': 'export {};\n' }, {
            files: {
                'bin/run': 'import \'from-bin\';\n',
                'node_modules/@s/single/package.json': JSON.stringify({ bin: 'cli.js' }),
                'node_modules/multi/package.json': JSON.stringify({ bin: { 'multi-a': 'a.js' } }),
                'node_modules/runner/package.json': JSON.stringify({ bin: { runner: 'r.js' } }),
                'node_modules/silent/package.json': JSON.stringify({ name: 'silent' })
            },
            manifest: manifest({
                bin: './bin/run',
                dependencies: { '@s/single': '1', 'from-bin': '1', multi: '1', runner: '1', silent: '1' },
                scripts: { a: 'CI=1 multi-a --flag', b: 'npx -y single', c: 'pnpm exec runner', d: 'npx' }
            })
        })).toEqual(['package.json:16 dependencies.silent']);
    });

    it('counts packages a project file locates through require.resolve, import.meta.resolve and createRequire', () => {
        let source = [
            'import { createRequire } from \'module\';',
            'import module from \'module\';',
            'declare let require: { resolve(specifier: string): string };',
            'declare let name: string;',
            'require.resolve(\'located/package.json\');',
            'import.meta.resolve(\'@s/meta\');',
            'createRequire(import.meta.url).resolve(\'factory/sub\');',
            'module.createRequire(import.meta.url).resolve(`member`);',
            'require.resolve(\'./relative\');',
            'require.resolve(name);',
            'require.resolve();',
            'other.resolve(\'not-require\');',
            'make().resolve(\'not-factory\');',
            'make()().resolve(\'nested-call\');',
            'export function f(): void { void new.target.resolve(\'not-meta\'); }',
            ''
        ].join('\n');

        expect(names(run({ 'index.ts': source }, {
            manifest: manifest({
                dependencies: {
                    '@s/meta': '1', factory: '1', located: '1', member: '1',
                    'nested-call': '1', 'not-factory': '1', 'not-meta': '1', 'not-require': '1'
                }
            })
        }))).toEqual(['nested-call', 'not-factory', 'not-meta', 'not-require']);
    });

    it('counts the JS plugins of the root oxlint config and the configs it extends inside the project', () => {
        expect(names(run({ 'index.ts': 'export {};\n' }, {
            files: {
                'lint/base.json': JSON.stringify({
                    extends: ['../node_modules/shared/oxlintrc.json'],
                    jsPlugins: ['from-base']
                }),
                'node_modules/shared/oxlintrc.json': JSON.stringify({ jsPlugins: ['from-dependency'] }),
                'oxlintrc.json': JSON.stringify({
                    extends: ['./lint/base.json'],
                    jsPlugins: ['from-string/plugin', { name: 'object', specifier: '@s/from-object' }, './local.js']
                })
            },
            manifest: manifest({
                dependencies: { '@s/from-object': '1', 'from-base': '1', 'from-dependency': '1', 'from-string': '1' }
            })
        }))).toEqual(['from-dependency']);
    });

    it('takes a relative JS plugin of an oxlint config as an entry point, mapped back to its source', () => {
        let sources = { 'index.ts': 'export {};\n', 'plugin.ts': 'export default {};\n' };

        expect(run(sources)).toEqual(['src/plugin.ts (file)']);
        expect(run(sources, { files: { 'oxlintrc.json': JSON.stringify({ jsPlugins: ['./build/plugin.js'] }) } })).toEqual([]);
    });

    it('counts the JS plugins of the config the lint picks and of the root .oxlintrc.json', () => {
        expect(names(run({ 'index.ts': 'export {};\n' }, {
            files: {
                '.oxlintrc.json': JSON.stringify({ jsPlugins: ['from-dot'] }),
                'oxlintrc.local.json': JSON.stringify({ jsPlugins: ['from-local'] })
            },
            manifest: manifest({ dependencies: { 'from-dot': '1', 'from-local': '1', unused: '1' } })
        }))).toEqual(['unused']);
    });
});
