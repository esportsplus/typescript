import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { API } from 'typescript/sync';
import { build } from '~/cli/tsc';
import { createFixture, MARKER_PLUGIN, snapshotTree } from './fixtures';
import { originals } from '../compiler/mappings';
import { scratch } from '../scratch';
import { pathToFileURL } from 'url';

import fs from 'fs';
import os from 'os';
import path from 'path';
import viteConfig from '../../vitest.config';


const BACKSLASH_REGEX = /\\/g;

const ALIAS_INJECT_PLUGIN = 'export default { patterns: ["./util"], transform: () => ({ imports: [{ package: "~/runtime", add: ["helper"] }], prepend: ["export const injected = helper;"] }) };';

const IMPORT_INJECT_PLUGIN = 'export default { patterns: ["./util"], transform: () => ({ imports: [{ package: "./runtime", add: ["helper"] }], prepend: ["export const injected = helper;"] }) };';


describe('emit contract', () => {
    let api: API,
        cleanup: () => void,
        exits: number[],
        originalArgv: string[],
        tmpDir: string;

    beforeAll(() => {
        api = new API({ cwd: os.tmpdir() });
    });

    afterAll(() => {
        api.close();
    });

    beforeEach(() => {
        exits = [];
        originalArgv = process.argv;
        ({ cleanup, dir: tmpDir } = scratch('.fixture-emit-contract-', true));

        vi.spyOn(process, 'exit').mockImplementation(((code?: number): never => {
            exits.push(code ?? 0);

            throw new Error(`@esportsplus/typescript: emit-contract-test: process.exit(${code ?? 0})`);
        }) as typeof process.exit);
    });

    afterEach(() => {
        process.argv = originalArgv;
        vi.restoreAllMocks();
        cleanup();
    });

    it('refreshes the owned project between files when plugins advance its snapshot', async () => {
        let tsconfigPath = createFixture(tmpDir, {
            sources: {
                'first.ts': 'export const first = 1;',
                'second.ts': 'export const second = 2;'
            },
            tsconfig: {
                compilerOptions: {
                    module: 'esnext', moduleResolution: 'bundler',
                    skipLibCheck: true, target: 'esnext', types: []
                },
                files: ['./src/first.ts', './src/second.ts']
            }
        });
        fs.writeFileSync(path.join(tmpDir, 'plugin.mjs'),
            'export default [{ transform: () => ({ prepend: ["export const injected = 1;"] }) }, { transform: () => ({}) }];');
        process.argv = [process.execPath, 'esportsplus-tsc', '-p', tsconfigPath, '--noEmit'];

        await expect(build(tsconfigPath.replace(/\\/g, '/'), [{ transform: './plugin.mjs' }], undefined, true))
            .rejects.toThrow('process.exit(0)');
        expect(exits).toEqual([0]);
    });

    it('composed .js.map resolves post-injection lines and untouched columns to real source', async () => {
        let outDir = path.join(tmpDir, 'out'),
            source = 'export const untouched = 123;\nexport const value = untouched + 1;\n',
            tsconfigPath = createFixture(tmpDir, {
                sources: {
                    'index.ts': source
                },
                tsconfig: {
                    compilerOptions: {
                        declaration: false,
                        module: 'esnext',
                        moduleResolution: 'bundler',
                        outDir: './out',
                        rootDir: './src',
                        skipLibCheck: true,
                        sourceMap: true,
                        target: 'esnext'
                    },
                    files: ['./src/index.ts']
                }
            });

        fs.writeFileSync(path.join(tmpDir, 'plugin.mjs'), MARKER_PLUGIN);
        process.argv = [process.execPath, 'esportsplus-tsc', '-p', tsconfigPath];

        await expect(build(tsconfigPath, [{ transform: './plugin.mjs' }], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toContain(0);

        let map = JSON.parse(fs.readFileSync(path.join(outDir, 'index.js.map'), 'utf8')),
            segments = originals(map.mappings),
            lines = source.split('\n');

        expect(map.sources).toEqual(['../src/index.ts']);
        expect(map.sourcesContent).toBeUndefined();

        // No segment may resolve past the last real source line (bug produced phantom lines from the mirror's injected offset).
        expect(segments.every((s) => s.line <= 1)).toBe(true);

        // Both real source lines are reachable — post-injection lines are not collapsed onto line 0.
        expect(segments.some((s) => s.line === 0)).toBe(true);
        expect(segments.some((s) => s.line === 1)).toBe(true);

        // Untouched column on an untouched line resolves exactly: the `untouched` reference on real line 1.
        let referenceColumn = lines[1].indexOf('untouched');

        expect(referenceColumn).toBeGreaterThan(0);
        expect(segments.some((s) => s.line === 1 && s.column === referenceColumn)).toBe(true);

        // And its declaration on real line 0 at its own exact column.
        let declarationColumn = lines[0].indexOf('untouched');

        expect(segments.some((s) => s.line === 0 && s.column === declarationColumn)).toBe(true);
    });

    it('passthrough-parity oracle: shipped config shape with zero plugins emits exact tree with Node-loadable specifiers', async () => {
        let tsconfigPath = createFixture(tmpDir, {
            sources: {
                'index.ts': "import { value } from './util';\n\nexport const result = value;\n",
                'util.ts': 'export const value = 1;\n'
            }
        });

        process.argv = [process.execPath, 'esportsplus-tsc', '-p', tsconfigPath];

        await expect(build(tsconfigPath, [], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toContain(0);

        let buildDir = path.join(tmpDir, 'build');

        expect(snapshotTree(buildDir)).toEqual(['index.d.ts', 'index.js', 'util.d.ts', 'util.js']);

        expect(fs.readFileSync(path.join(buildDir, 'index.js'), 'utf8')).toContain("from './util.js'");
    });

    it('fixtures helper is excluded by vitest discovery globs, unlike a real suite', () => {
        let helper = path.resolve(import.meta.dirname, 'fixtures.ts'),
            include = Array.isArray(viteConfig.test?.include) ? viteConfig.test.include : [],
            repoRoot = path.resolve(import.meta.dirname, '../..'),
            relativeHelper = path.relative(repoRoot, helper).replace(BACKSLASH_REGEX, '/'),
            relativeSuite = path.relative(repoRoot, path.resolve(import.meta.dirname, 'emit-contract.test.ts')).replace(BACKSLASH_REGEX, '/');

        expect(fs.existsSync(helper)).toBe(true);
        expect(include.length).toBeGreaterThan(0);
        // Checked against the LIVE config, so a glob widening that captured fixtures.ts would fail here.
        expect(include.some((pattern) => path.matchesGlob(relativeHelper, pattern))).toBe(false);
        expect(include.some((pattern) => path.matchesGlob(relativeSuite, pattern))).toBe(true);
        expect(typeof createFixture).toBe('function');
        expect(typeof snapshotTree).toBe('function');
    });

    it('shipped shape (declaration) keeps .d.ts parity and applies the plugin transform', async () => {
        let buildDir = path.join(tmpDir, 'build'),
            tsconfigPath = createFixture(tmpDir, {
                sources: {
                    'index.ts': "import { value } from './util';\n\nexport const result = value;\n",
                    'util.ts': 'export const value = 1;\n'
                }
            });

        fs.writeFileSync(path.join(tmpDir, 'plugin.mjs'), MARKER_PLUGIN);
        process.argv = [process.execPath, 'esportsplus-tsc', '-p', tsconfigPath];

        await expect(build(tsconfigPath, [], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toContain(0);

        let reference = snapshotTree(buildDir);

        fs.rmSync(buildDir, { force: true, recursive: true });
        exits.length = 0;

        await expect(build(tsconfigPath, [{ transform: './plugin.mjs' }], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toContain(0);

        let plugged = snapshotTree(buildDir);

        expect(plugged).toEqual(reference);
        expect(plugged.filter((entry) => entry.endsWith('.d.ts'))).toEqual(['index.d.ts', 'util.d.ts']);
        expect(fs.readFileSync(path.join(buildDir, 'index.js'), 'utf8')).toContain('__TRANSFORMED__');
        expect(fs.readFileSync(path.join(buildDir, 'util.js'), 'utf8')).toContain('__TRANSFORMED__');
    });

    // Emit runs with --noCheck, so an error only declaration emit can find must be gathered before it
    it('a declaration-emit error fails the build before anything is emitted', async () => {
        let buildDir = path.join(tmpDir, 'build'),
            errors: string[] = [],
            tsconfigPath = createFixture(tmpDir, {
                sources: {
                    // TS4094: only declaration emit rejects a private member on an exported class expression
                    'index.ts': 'export const Value = class {\n    private secret = 1;\n};\n'
                }
            });

        vi.spyOn(console, 'error').mockImplementation((message: unknown) => {
            errors.push(String(message));
        });
        fs.writeFileSync(path.join(tmpDir, 'plugin.mjs'), MARKER_PLUGIN);
        process.argv = [process.execPath, 'esportsplus-tsc', '-p', tsconfigPath];

        await expect(build(tsconfigPath, [{ transform: './plugin.mjs' }], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toEqual([1]);
        expect(errors.join('\n')).toContain('src/index.ts');
        expect(fs.existsSync(buildDir)).toBe(false);
    });

    it('extensionless specifiers gain .js for author-written and plugin-injected imports alike', async () => {
        let buildDir = path.join(tmpDir, 'build'),
            tsconfigPath = createFixture(tmpDir, {
                compilerOptions: { noUnusedLocals: false },
                sources: {
                    'index.ts': "import { value } from './util';\n\nexport const result = value;\n",
                    'runtime.ts': 'export const helper = 1;\n',
                    'util.ts': 'export const value = 1;\n'
                }
            });

        fs.writeFileSync(path.join(tmpDir, 'plugin.mjs'), IMPORT_INJECT_PLUGIN);
        process.argv = [process.execPath, 'esportsplus-tsc', '-p', tsconfigPath];

        await expect(build(tsconfigPath, [], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toContain(0);

        let reference = snapshotTree(buildDir);

        fs.rmSync(buildDir, { force: true, recursive: true });
        exits.length = 0;

        await expect(build(tsconfigPath, [{ transform: './plugin.mjs' }], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toContain(0);
        expect(snapshotTree(buildDir)).toEqual(reference);

        let emitted = fs.readFileSync(path.join(buildDir, 'index.js'), 'utf8');

        expect(emitted).toContain("from './util.js'");
        expect(emitted).toContain("from './runtime.js'");
        expect(fs.readFileSync(path.join(buildDir, 'index.d.ts'), 'utf8')).not.toMatch(/from '\.\/[a-z]+'/);
    });

    it('a plugin-injected ~/ specifier is rewritten to the emitted relative path', async () => {
        let buildDir = path.join(tmpDir, 'build'),
            tsconfigPath = createFixture(tmpDir, {
                compilerOptions: { noUnusedLocals: false },
                sources: {
                    'index.ts': "import { value } from './util';\n\nexport const result = value;\n",
                    'runtime.ts': 'export const helper = 1;\n',
                    'util.ts': 'export const value = 1;\n'
                }
            });

        fs.writeFileSync(path.join(tmpDir, 'plugin.mjs'), ALIAS_INJECT_PLUGIN);
        process.argv = [process.execPath, 'esportsplus-tsc', '-p', tsconfigPath];

        await expect(build(tsconfigPath, [{ transform: './plugin.mjs' }], api)).rejects.toThrow(/process\.exit/);

        let emitted = fs.readFileSync(path.join(buildDir, 'index.js'), 'utf8');

        expect(exits).toEqual([0]);
        expect(emitted).toContain("from './runtime.js'");
        expect(emitted).not.toContain('~/');
    });

    it('rewrites ~/ type imports in .d.ts and value imports in .js to relative .js specifiers', async () => {
        let buildDir = path.join(tmpDir, 'build'),
            tsconfigPath = createFixture(tmpDir, {
                sources: {
                    'make.ts': "import type { Shape } from '~/types';\n\nexport const make = (): Shape => ({ size: 1 });\n",
                    'nested/use.ts': "import type { Shape } from '~/types';\nimport { make } from '~/make';\n\nexport const shape: Shape = make();\nexport type Lazy = import('~/types').Shape;\n",
                    'types.ts': 'export type Shape = { size: number };\n'
                }
            });

        fs.writeFileSync(path.join(tmpDir, 'plugin.mjs'), MARKER_PLUGIN);
        process.argv = [process.execPath, 'esportsplus-tsc', '-p', tsconfigPath];

        for (let plugins of [[], [{ transform: './plugin.mjs' }]]) {
            fs.rmSync(buildDir, { force: true, recursive: true });
            exits.length = 0;

            await expect(build(tsconfigPath, plugins, api)).rejects.toThrow(/process\.exit/);

            let declaration = fs.readFileSync(path.join(buildDir, 'make.d.ts'), 'utf8'),
                nested = fs.readFileSync(path.join(buildDir, 'nested', 'use.d.ts'), 'utf8'),
                value = fs.readFileSync(path.join(buildDir, 'nested', 'use.js'), 'utf8');

            expect(exits).toEqual([0]);
            expect(declaration).toContain("from './types.js'");
            expect(nested).toContain("from '../types.js'");
            expect(nested).toContain("import('../types.js')");
            expect(value).toContain("from '../make.js'");
            expect(declaration + nested + value).not.toContain('~/');

            let module = await import(pathToFileURL(path.join(buildDir, 'nested', 'use.js')).href + '?' + plugins.length) as { shape: unknown };

            expect(module.shape).toEqual({ size: 1 });
        }
    });

    it('resolves a wildcard alias naming a directory to its index', async () => {
        let buildDir = path.join(tmpDir, 'build'),
            tsconfigPath = createFixture(tmpDir, {
                sources: {
                    'dir/index.ts': 'export const value = 1;\n',
                    'dir/types.ts': 'export type Value = number;\n',
                    'index.ts': "import { value } from '~/dir';\n\nexport { value };\nexport type { Value } from '~/dir/types';\n"
                }
            });

        process.argv = [process.execPath, 'esportsplus-tsc', '-p', tsconfigPath];

        await expect(build(tsconfigPath, [], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toEqual([0]);
        expect(fs.readFileSync(path.join(buildDir, 'index.js'), 'utf8')).toContain("from './dir/index.js'");
        expect(fs.readFileSync(path.join(buildDir, 'index.d.ts'), 'utf8')).toContain("from './dir/index.js'");
        expect(fs.readFileSync(path.join(buildDir, 'index.d.ts'), 'utf8')).toContain("from './dir/types.js'");
    });

    it('rewrites an exact alias, trying targets in order and resolving relative targets without baseUrl', async () => {
        let buildDir = path.join(tmpDir, 'build'),
            tsconfigPath = createFixture(tmpDir, {
                compilerOptions: {
                    paths: {
                        '#settings': ['./src/missing', './src/config/settings'],
                        '~/*': ['./src/*']
                    }
                },
                sources: {
                    'config/settings.ts': 'export const settings = { debug: false };\n',
                    'index.ts': "import { settings } from '#settings';\n\nexport const debug = settings.debug;\n"
                }
            });

        process.argv = [process.execPath, 'esportsplus-tsc', '-p', tsconfigPath];

        await expect(build(tsconfigPath, [], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toEqual([0]);
        expect(fs.readFileSync(path.join(buildDir, 'index.js'), 'utf8')).toContain("from './config/settings.js'");
    });

    it('points .d.ts specifiers at declarationDir when it differs from outDir', async () => {
        let outDir = path.join(tmpDir, 'build'),
            typesDir = path.join(tmpDir, 'types'),
            tsconfigPath = createFixture(tmpDir, {
                compilerOptions: { declarationDir: './types' },
                sources: {
                    'nested/index.ts': "import type { Shape } from '~/types';\nimport { size } from '~/size';\n\nexport const shape: Shape = { size };\nexport { size };\n",
                    'size.ts': 'export const size = 1;\n',
                    'types.ts': 'export type Shape = { size: number };\n'
                }
            });

        fs.writeFileSync(path.join(tmpDir, 'plugin.mjs'), MARKER_PLUGIN);
        process.argv = [process.execPath, 'esportsplus-tsc', '-p', tsconfigPath];

        for (let plugins of [[], [{ transform: './plugin.mjs' }]]) {
            fs.rmSync(outDir, { force: true, recursive: true });
            fs.rmSync(typesDir, { force: true, recursive: true });
            exits.length = 0;

            await expect(build(tsconfigPath, plugins, api)).rejects.toThrow(/process\.exit/);

            let declaration = fs.readFileSync(path.join(typesDir, 'nested', 'index.d.ts'), 'utf8');

            expect(exits).toEqual([0]);
            expect(snapshotTree(outDir).filter((entry) => entry.endsWith('.d.ts'))).toEqual([]);
            expect(fs.readFileSync(path.join(outDir, 'nested', 'index.js'), 'utf8')).toContain("from '../size.js'");
            expect(declaration).toContain("from '../types.js'");
            expect(declaration).toContain("from '../size.js'");
        }
    });

    it('literal-relative include shape exits 0 and keeps tree parity (TS6059 regression)', async () => {
        let outDir = path.join(tmpDir, 'out'),
            tsconfigPath = createFixture(tmpDir, {
                sources: {
                    'index.ts': 'export const a = 1;\n',
                    'util.ts': 'export const b = 2;\n'
                },
                tsconfig: {
                    compilerOptions: {
                        declaration: true,
                        module: 'esnext',
                        moduleResolution: 'bundler',
                        outDir: './out',
                        rootDir: './src',
                        skipLibCheck: true,
                        target: 'esnext'
                    },
                    include: ['./src/**/*']
                }
            });

        fs.writeFileSync(path.join(tmpDir, 'plugin.mjs'), MARKER_PLUGIN);
        process.argv = [process.execPath, 'esportsplus-tsc', '-p', tsconfigPath];

        await expect(build(tsconfigPath, [], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toContain(0);

        let reference = snapshotTree(outDir);

        fs.rmSync(outDir, { force: true, recursive: true });
        exits.length = 0;

        await expect(build(tsconfigPath, [{ transform: './plugin.mjs' }], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toContain(0);
        expect(exits).not.toContain(2);
        expect(snapshotTree(outDir)).toEqual(reference);
        expect(fs.readFileSync(path.join(outDir, 'index.js'), 'utf8')).toContain('__TRANSFORMED__');
    });

    it('files + rootDir shape emits at the output root with no gained src segment', async () => {
        let outDir = path.join(tmpDir, 'out'),
            tsconfigPath = createFixture(tmpDir, {
                sources: {
                    'index.ts': 'export const a = 1;\n'
                },
                tsconfig: {
                    compilerOptions: {
                        declaration: false,
                        module: 'esnext',
                        moduleResolution: 'bundler',
                        outDir: './out',
                        rootDir: './src',
                        skipLibCheck: true,
                        sourceMap: true,
                        target: 'esnext'
                    },
                    files: ['./src/index.ts']
                }
            });

        fs.writeFileSync(path.join(tmpDir, 'plugin.mjs'), MARKER_PLUGIN);
        process.argv = [process.execPath, 'esportsplus-tsc', '-p', tsconfigPath];

        await expect(build(tsconfigPath, [], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toContain(0);

        let reference = snapshotTree(outDir);

        expect(reference).toEqual(['index.js', 'index.js.map']);

        fs.rmSync(outDir, { force: true, recursive: true });
        exits.length = 0;

        await expect(build(tsconfigPath, [{ transform: './plugin.mjs' }], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toContain(0);

        let plugged = snapshotTree(outDir);

        expect(plugged).toEqual(['index.js', 'index.js.map']);
        expect(plugged.every((entry) => !entry.startsWith('src/'))).toBe(true);
        expect(fs.existsSync(path.join(outDir, 'index.js.map'))).toBe(true);
        expect(fs.readFileSync(path.join(outDir, 'index.js'), 'utf8')).toContain('__TRANSFORMED__');
    });

    it('publishes nothing from a transformed project with a type error, and leaves no mirror', async () => {
        let tsconfigPath = createFixture(tmpDir, {
            compilerOptions: { outDir: './build', rootDir: './src' },
            sources: { 'index.ts': 'export const broken: number = "text";\n' }
        });

        fs.writeFileSync(path.join(tmpDir, 'plugin.mjs'), MARKER_PLUGIN);
        vi.spyOn(console, 'error').mockImplementation(() => {});

        await expect(build(tsconfigPath, [{ transform: './plugin.mjs' }], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toEqual([1]);
        expect(fs.readdirSync(tmpDir).filter((name) => name === 'build' || name.startsWith('.esportsplus-tsc-'))).toEqual([]);
    });

    it('a source outside the project root fails loudly before writing any emit outside the mirror', async () => {
        let projectDir = path.join(tmpDir, 'project');

        fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, 'outside.ts'), 'export const outside = 1;\n');
        fs.writeFileSync(path.join(projectDir, 'src', 'index.ts'), 'export const inside = 1;\n');

        let tsconfigPath = path.join(projectDir, 'tsconfig.json');

        // rootDir points at the shared parent so the program typechecks cleanly (no TS6059); the mirror
        // root is the narrower tsconfig dir, so `../outside.ts` still escapes it and must trip the guard.
        fs.writeFileSync(tsconfigPath, JSON.stringify({
            compilerOptions: {
                declaration: false,
                module: 'esnext',
                moduleResolution: 'bundler',
                outDir: './out',
                rootDir: '..',
                skipLibCheck: true,
                target: 'esnext'
            },
            files: ['./src/index.ts', '../outside.ts']
        }));

        fs.writeFileSync(path.join(tmpDir, 'plugin.mjs'), MARKER_PLUGIN);
        process.argv = [process.execPath, 'esportsplus-tsc', '-p', tsconfigPath];

        await expect(build(tsconfigPath, [{ transform: '../plugin.mjs' }], api)).rejects.toThrow(
            /@esportsplus\/typescript: source .* resolves outside the project root/
        );

        // The guard fired before any emit ran: no output tree, and the sibling source's directory gained nothing.
        expect(fs.existsSync(path.join(projectDir, 'out'))).toBe(false);
        expect(fs.readdirSync(tmpDir).some((entry) => entry.endsWith('.js') && entry !== 'plugin.mjs')).toBe(false);
        expect(fs.readdirSync(tmpDir).some((entry) => entry.startsWith('.esportsplus-tsc-'))).toBe(false);
    });
});
