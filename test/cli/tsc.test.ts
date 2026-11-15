import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { API, type Diagnostic, DiagnosticCategory } from 'typescript/sync';
import { build, classifyFlags, isPlugin, layout, loadPlugins, main, normalizePath, projectPath, resolvePluginConfigs, runAnalyze } from '~/cli/tsc';
import { flatten, format } from '~/cli/diagnostics';
import { captureErrors, createFixtureDir, hasPrefixedError, MARKER_PLUGIN, mockExit, useTmpDir } from './fixtures';
import checkers from '~/guard/checker';
import languageService from '~/compiler/language-service';
import sourcemap from '~/compiler/sourcemap';

import fs from 'fs';
import os from 'os';
import path from 'path';


const ANSI_REGEX = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g');

const BACKSLASH_REGEX = /\\/g;

const NO_FLAGS = { forwarded: false, informational: false, noEmit: false, watch: false };

const VALUE_SOURCE = 'export const value = 1;\n';


// Live async tsgo API clients this process spawned: the language service's, not the sync `api`
function asyncClients(): number {
    let count = 0,
        handles = (process as unknown as { _getActiveHandles(): unknown[] })._getActiveHandles();

    for (let i = 0, n = handles.length; i < n; i++) {
        let handle = handles[i] as { constructor: { name: string }; spawnargs?: string[] };

        if (handle.constructor.name === 'ChildProcess' && handle.spawnargs?.includes('--async')) {
            count++;
        }
    }

    return count;
}


describe('isPlugin', () => {
    it('returns true for valid plugin', () => {
        expect(isPlugin({ transform: () => {} })).toBe(true);
    });

    it('returns false for null', () => {
        expect(isPlugin(null)).toBe(false);
    });

    it('returns false for empty object', () => {
        expect(isPlugin({})).toBe(false);
    });

    it('returns false when transform is not a function', () => {
        expect(isPlugin({ transform: 'not-fn' })).toBe(false);
    });

    it('returns false for primitives', () => {
        expect(isPlugin(42)).toBe(false);
        expect(isPlugin('str')).toBe(false);
        expect(isPlugin(undefined)).toBe(false);
    });
});


describe('normalizePath', () => {
    it('converts backslashes to forward slashes', () => {
        let result = normalizePath('C:\\foo\\bar.ts');

        expect(result).not.toContain('\\');
        expect(result).toContain('/foo/bar');
    });

    it('resolves to absolute path', () => {
        expect(path.isAbsolute(normalizePath('relative/file.ts'))).toBe(true);
    });
});


describe('projectPath', () => {
    let tmpDir = useTmpDir('tsc-project-');

    it('uses the config named by -p, including a project directory', () => {
        let other = path.join(tmpDir(), 'other');

        fs.mkdirSync(other);
        fs.writeFileSync(path.join(other, 'tsconfig.json'), '{}');

        expect(projectPath(['-p', other])).toBe(path.join(other, 'tsconfig.json'));
        expect(projectPath(['--project', path.join(other, 'tsconfig.json')])).toBe(path.join(other, 'tsconfig.json'));
    });

    it('leaves config discovery to findConfig without a project argument', () => {
        expect(projectPath([])).toBeNull();
    });

    it('selects the explicit plugin project instead of the default config', () => {
        let defaultConfig = path.join(tmpDir(), 'tsconfig.json'),
            otherConfig = path.join(tmpDir(), 'other.json');

        fs.writeFileSync(defaultConfig, JSON.stringify({ compilerOptions: {} }));
        fs.writeFileSync(otherConfig, JSON.stringify({
            compilerOptions: { plugins: [{ transform: './plugin.mjs' }] }
        }));

        expect(resolvePluginConfigs(defaultConfig)).toEqual([]);
        expect(resolvePluginConfigs(projectPath(['-p', otherConfig])!)).toEqual([{ transform: './plugin.mjs' }]);
    });
});


describe('loadPlugins', () => {
    let tmpDir = useTmpDir('tsc-test-');

    function load(file: string, content: string): ReturnType<typeof loadPlugins> {
        fs.writeFileSync(path.join(tmpDir(), file), content);

        return loadPlugins([{ transform: './' + file }], tmpDir());
    }

    it('loads a valid plugin with transform export', async () => {
        let plugins = await load('plugin.mjs', 'export default { transform: () => ({}) };');

        expect(plugins).toHaveLength(1);
        expect(typeof plugins[0].transform).toBe('function');
    });

    it('loads a factory function that returns a plugin', async () => {
        let plugins = await load('factory.mjs', 'export default function() { return { transform: () => ({}) }; };');

        expect(plugins).toHaveLength(1);
        expect(typeof plugins[0].transform).toBe('function');
    });

    it('loads array of plugins', async () => {
        expect(await load('array.mjs', 'export default [{ transform: () => ({}) }, { transform: () => ({}) }];')).toHaveLength(2);
    });

    it('rejects an invalid plugin format instead of silently skipping', async () => {
        await expect(load('invalid.mjs', 'export default { notTransform: true };')).rejects.toThrow(/invalid plugin format/);
    });

    it('rejects an invalid array element instead of silently dropping it', async () => {
        await expect(load('mixed.mjs', 'export default [{ transform: () => ({}) }, { bad: true }];')).rejects.toThrow(/\[1\]/);
    });

    it('resolves relative paths from root', async () => {
        expect(await load('relative.mjs', 'export default { transform: () => ({}) };')).toHaveLength(1);
    });
});


describe('classifyFlags', () => {
    it('flags every informational spelling as informational', () => {
        for (let arg of ['--help', '-h', '--version', '-v', '--init', '--showConfig']) {
            expect(classifyFlags([arg])).toEqual({ ...NO_FLAGS, informational: true });
        }
    });

    it('flags both --noEmit spellings as noEmit', () => {
        expect(classifyFlags(['--noEmit'])).toEqual({ ...NO_FLAGS, noEmit: true });
        expect(classifyFlags(['-noEmit'])).toEqual({ ...NO_FLAGS, noEmit: true });
    });

    it('flags both watch spellings as watch', () => {
        expect(classifyFlags(['--watch'])).toEqual({ ...NO_FLAGS, watch: true });
        expect(classifyFlags(['-w'])).toEqual({ ...NO_FLAGS, watch: true });
    });

    it('leaves an ordinary build argv unflagged', () => {
        expect(classifyFlags(['-p', 'tsconfig.json'])).toEqual(NO_FLAGS);
        expect(classifyFlags([])).toEqual(NO_FLAGS);
        expect(classifyFlags(['--project=tsconfig.json', '--noEmit']).forwarded).toBe(false);
    });

    it('flags compiler flags only tsc.js applies as forwarded', () => {
        expect(classifyFlags(['-p', 'tsconfig.json', '--strict']).forwarded).toBe(true);
        expect(classifyFlags(['--outDir', 'out']).forwarded).toBe(true);
        expect(classifyFlags(['--outDir=out']).forwarded).toBe(true);
        expect(classifyFlags(['-b']).forwarded).toBe(true);
    });
});


describe('layout', () => {
    let tmpDir = useTmpDir('tsc-layout-');

    function writeTsconfig(): string {
        let tsconfigPath = path.join(tmpDir(), 'tsconfig.json');

        fs.mkdirSync(path.join(tmpDir(), 'src'));
        fs.writeFileSync(path.join(tmpDir(), 'src', 'index.ts'), VALUE_SOURCE);
        fs.writeFileSync(tsconfigPath, JSON.stringify({ compilerOptions: { outDir: './build' }, include: ['src'] }));

        return tsconfigPath;
    }

    it('applies a layout flag given as a separate value', () => {
        let [options, fileNames] = layout(writeTsconfig(), ['--outDir', 'out']);

        expect(options.outDir).toBe(path.resolve('out'));
        expect(fileNames).toHaveLength(1);
    });

    it('applies a layout flag given as --flag=value, case-insensitively', () => {
        let [options] = layout(writeTsconfig(), ['--outDir=out', '--declarationdir=types', '--rootDir=src']);

        expect(options.outDir).toBe(path.resolve('out'));
        expect(options.declarationDir).toBe(path.resolve('types'));
        expect(options.rootDir).toBe(path.resolve('src'));
    });

    it('keeps the configured value when a layout flag has no value', () => {
        let tsconfigPath = writeTsconfig();

        expect(normalizePath(String(layout(tsconfigPath, ['--outDir'])[0].outDir))).toBe(normalizePath(path.join(tmpDir(), 'build')));
        expect(normalizePath(String(layout(tsconfigPath, ['--outDir='])[0].outDir))).toBe(normalizePath(path.join(tmpDir(), 'build')));
    });
});


describe('build', () => {
    let COMPILER_OPTIONS = { module: 'esnext', moduleResolution: 'bundler', outDir: './out', skipLibCheck: true, target: 'esnext' },
        api: API,
        exits: number[],
        originalArgv: string[],
        tmpDir = useTmpDir('tsc-build-');

    function expectTransformed(): void {
        let emitted = path.join(tmpDir(), 'out', 'index.js');

        expect(fs.existsSync(emitted)).toBe(true);
        expect(fs.readFileSync(emitted, 'utf8')).toContain('__TRANSFORMED__');
    }

    function writeProject(source: string, plugin?: string, declaration = false): string {
        let tsconfigPath = path.join(tmpDir(), 'tsconfig.json');

        fs.writeFileSync(path.join(tmpDir(), 'index.ts'), source);

        if (plugin !== undefined) {
            fs.writeFileSync(path.join(tmpDir(), 'plugin.mjs'), plugin);
        }

        fs.writeFileSync(tsconfigPath, JSON.stringify({
            compilerOptions: declaration ? { declaration: true, ...COMPILER_OPTIONS } : COMPILER_OPTIONS,
            files: ['./index.ts']
        }));

        return tsconfigPath;
    }

    beforeAll(() => {
        api = new API({ cwd: os.tmpdir() });
    });

    afterAll(() => {
        api.close();
    });

    beforeEach(() => {
        exits = [];
        originalArgv = process.argv;
        process.argv = [process.execPath, 'esportsplus-tsc', '--noEmit'];
        mockExit(exits, 'build-test');
    });

    afterEach(() => {
        process.argv = originalArgv;
        vi.restoreAllMocks();
    });

    it('emits transformed sources to outDir and leaves originals untouched', async () => {
        let tsconfigPath = writeProject(VALUE_SOURCE, MARKER_PLUGIN, true);

        await expect(build(tsconfigPath, [{ transform: './plugin.mjs' }], api)).rejects.toThrow(/process\.exit/);

        expectTransformed();
        expect(fs.readFileSync(path.join(tmpDir(), 'index.ts'), 'utf8')).toBe(VALUE_SOURCE);
        expect(exits).toContain(0);
    });

    it('never writes the real source file at any point during a transformed emit', async () => {
        let tsconfigPath = writeProject(VALUE_SOURCE, MARKER_PLUGIN, true),
            sourcePath = path.join(tmpDir(), 'index.ts'),
            normalizedSource = path.resolve(sourcePath).replace(BACKSLASH_REGEX, '/'),
            original = fs.writeFileSync,
            writes: string[] = [];

        vi.spyOn(fs, 'writeFileSync').mockImplementation((...args: Parameters<typeof fs.writeFileSync>): void => {
            let file = args[0];

            if (typeof file === 'string') {
                writes.push(path.resolve(file).replace(BACKSLASH_REGEX, '/'));
            }

            (original as (...a: Parameters<typeof fs.writeFileSync>) => void)(...args);
        });

        await expect(build(tsconfigPath, [{ transform: './plugin.mjs' }], api)).rejects.toThrow(/process\.exit/);

        expect(writes.length).toBeGreaterThan(0);
        expect(writes).not.toContain(normalizedSource);
        expect(fs.readFileSync(sourcePath, 'utf8')).toBe(VALUE_SOURCE);
        expectTransformed();
    });

    it('consumes a JSONC tsconfig (comments + trailing commas) and applies its plugin', async () => {
        let tsconfigPath = path.join(tmpDir(), 'tsconfig.json');

        fs.writeFileSync(path.join(tmpDir(), 'index.ts'), VALUE_SOURCE);
        fs.writeFileSync(path.join(tmpDir(), 'plugin.mjs'), MARKER_PLUGIN);
        fs.writeFileSync(tsconfigPath, [
            '{',
            '    // project options',
            '    "compilerOptions": {',
            '        "declaration": true,',
            '        "module": "esnext",',
            '        "moduleResolution": "bundler",',
            '        "outDir": "./out",',
            '        "skipLibCheck": true,',
            '        "target": "esnext",',
            '    },',
            '    /* files to compile */',
            '    "files": ["./index.ts"],',
            '}',
            ''
        ].join('\n'));

        await expect(build(tsconfigPath, [{ transform: './plugin.mjs' }], api)).rejects.toThrow(/process\.exit/);

        expectTransformed();
    });

    it('gates a type error with a nonzero exit before emit', async () => {
        let tsconfigPath = writeProject('export const broken: number = "not a number";\n');

        await expect(build(tsconfigPath, [], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toContain(1);
        expect(fs.existsSync(path.join(tmpDir(), 'out'))).toBe(false);
    });

    // Unattached, every analyzer query would be a round-trip of its own
    it('analyzes through the program its own requests are batched against', async () => {
        let attach = vi.spyOn(checkers, 'attach'),
            tsconfigPath = writeProject(VALUE_SOURCE);

        await expect(build(tsconfigPath, [], api, true)).rejects.toThrow(/process\.exit/);

        expect(attach).toHaveBeenCalledWith(api, expect.objectContaining({ configFileName: expect.stringContaining('tsconfig.json') }));
        attach.mockRestore();
    });

    // The edit reaches the first statement, so the transform re-parses through the parse client
    it('closes every async tsgo client its transform started, the parse client included', async () => {
        let parse = vi.spyOn(languageService, 'parse'),
            tsconfigPath = writeProject(
                VALUE_SOURCE,
                'export default { transform: ({ sourceFile }) => ({ prepend: ["const P = 1;"], replacements: [{ generate: () => "export const value = 2;", node: sourceFile.statements[0] }] }) };'
            );

        await expect(build(tsconfigPath, [{ transform: './plugin.mjs' }], api)).rejects.toThrow(/process\.exit/);
        await new Promise((resolve) => {
            setTimeout(resolve, 50);
        });

        expect(exits).toEqual([0]);
        expect(parse).toHaveBeenCalled();
        expect(asyncClients()).toBe(0);
    });

    it('--noEmit runs the transform + typecheck gate but writes no artifacts', async () => {
        let tsconfigPath = writeProject(VALUE_SOURCE, MARKER_PLUGIN, true);

        await expect(build(tsconfigPath, [{ transform: './plugin.mjs' }], api, true)).rejects.toThrow(/process\.exit/);

        expect(exits).toContain(0);
        expect(fs.existsSync(path.join(tmpDir(), 'out'))).toBe(false);
    });

    it('--noEmit still gates a type error with exit 1 and writes no artifacts', async () => {
        let tsconfigPath = writeProject('export const broken: number = "not a number";\n', MARKER_PLUGIN);

        await expect(build(tsconfigPath, [{ transform: './plugin.mjs' }], api, true)).rejects.toThrow(/process\.exit/);

        expect(exits).toContain(1);
        expect(exits).not.toContain(0);
        expect(fs.existsSync(path.join(tmpDir(), 'out'))).toBe(false);
    });

    it('a plugin that fails isPlugin is a hard failure: exit 1, prefixed error, no output', async () => {
        let tsconfigPath = writeProject(VALUE_SOURCE, 'export default {};'),
            errors = captureErrors();

        await expect(build(tsconfigPath, [{ transform: './plugin.mjs' }], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toContain(1);
        expect(hasPrefixedError(errors, 'invalid plugin format')).toBe(true);
        expect(fs.existsSync(path.join(tmpDir(), 'out'))).toBe(false);
    });

    it('an invalid array element aborts the whole build: exit 1, indexed error, no output', async () => {
        let tsconfigPath = writeProject(VALUE_SOURCE, 'export default [{ transform: () => ({}) }, { bad: true }];'),
            errors = captureErrors();

        await expect(build(tsconfigPath, [{ transform: './plugin.mjs' }], api)).rejects.toThrow(/process\.exit/);

        expect(exits).toContain(1);
        expect(hasPrefixedError(errors, '[1]')).toBe(true);
        expect(fs.existsSync(path.join(tmpDir(), 'out'))).toBe(false);
    });

    it('resolves a plugin declared in an extended base config and runs the transform', async () => {
        let tsconfigPath = path.join(tmpDir(), 'tsconfig.json');

        fs.writeFileSync(path.join(tmpDir(), 'index.ts'), VALUE_SOURCE);
        fs.writeFileSync(path.join(tmpDir(), 'plugin.mjs'), MARKER_PLUGIN);
        fs.writeFileSync(path.join(tmpDir(), 'base.json'), JSON.stringify({
            compilerOptions: { declaration: true, module: 'esnext', moduleResolution: 'bundler', outDir: './out', plugins: [{ transform: './plugin.mjs' }], skipLibCheck: true, target: 'esnext' }
        }));
        fs.writeFileSync(tsconfigPath, JSON.stringify({
            extends: './base.json',
            files: ['./index.ts']
        }));

        let configs = resolvePluginConfigs(tsconfigPath);

        expect(configs).toEqual([{ transform: './plugin.mjs' }]);

        await expect(build(tsconfigPath, configs, api)).rejects.toThrow(/process\.exit/);

        expect(exits).toContain(0);
        expectTransformed();
    });
});


describe('resolvePluginConfigs extends resolution', () => {
    let tmpDir = useTmpDir('tsc-extends-');

    it('resolves a plugin from a package-specifier extends via require.resolve', () => {
        let pkgDir = path.join(tmpDir(), 'node_modules', 'shared-config'),
            tsconfigPath = path.join(tmpDir(), 'tsconfig.json');

        fs.mkdirSync(pkgDir, { recursive: true });
        fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'shared-config', version: '1.0.0' }));
        fs.writeFileSync(path.join(pkgDir, 'tsconfig.json'), JSON.stringify({
            compilerOptions: { plugins: [{ transform: './plugin.mjs' }] }
        }));
        fs.writeFileSync(tsconfigPath, JSON.stringify({
            extends: 'shared-config/tsconfig.json',
            files: ['./index.ts']
        }));

        expect(resolvePluginConfigs(tsconfigPath)).toEqual([{ transform: './plugin.mjs' }]);
    });

    it('merges plugins across an array of extends, the later base winning', () => {
        let tsconfigPath = path.join(tmpDir(), 'tsconfig.json');

        fs.writeFileSync(path.join(tmpDir(), 'a.json'), JSON.stringify({ compilerOptions: { strict: true } }));
        fs.writeFileSync(path.join(tmpDir(), 'b.json'), JSON.stringify({ compilerOptions: { plugins: [{ transform: './plugin.mjs' }] } }));
        fs.writeFileSync(tsconfigPath, JSON.stringify({
            extends: ['./a.json', './b.json'],
            files: ['./index.ts']
        }));

        expect(resolvePluginConfigs(tsconfigPath)).toEqual([{ transform: './plugin.mjs' }]);
    });

    it('returns no configs when no config in the chain declares plugins', () => {
        let tsconfigPath = path.join(tmpDir(), 'tsconfig.json');

        fs.writeFileSync(path.join(tmpDir(), 'base.json'), JSON.stringify({ compilerOptions: { strict: true } }));
        fs.writeFileSync(tsconfigPath, JSON.stringify({
            extends: './base.json',
            files: ['./index.ts']
        }));

        expect(resolvePluginConfigs(tsconfigPath)).toEqual([]);
    });
});


describe('main flag gating', () => {
    let exits: number[],
        originalArgv: string[],
        tmpDir = useTmpDir('tsc-main-');

    beforeEach(() => {
        exits = [];
        originalArgv = process.argv;
        mockExit(exits, 'main-test');
    });

    afterEach(() => {
        process.argv = originalArgv;
        vi.restoreAllMocks();
    });

    it('--watch on a plugin project exits 1 with a prefixed error and never builds', () => {
        fs.writeFileSync(path.join(tmpDir(), 'index.ts'), VALUE_SOURCE);
        fs.writeFileSync(path.join(tmpDir(), 'tsconfig.json'), JSON.stringify({
            compilerOptions: { module: 'esnext', moduleResolution: 'bundler', outDir: './out', plugins: [{ transform: './plugin.mjs' }], skipLibCheck: true, target: 'esnext' },
            files: ['./index.ts']
        }));

        let errors = captureErrors();

        vi.spyOn(process, 'cwd').mockReturnValue(tmpDir());
        vi.spyOn(console, 'log').mockImplementation(() => {});

        process.argv = [process.execPath, 'esportsplus-tsc', '--watch'];

        expect(() => main()).toThrow(/process\.exit/);
        expect(exits).toContain(1);
        expect(hasPrefixedError(errors, '--watch')).toBe(true);
        expect(fs.existsSync(path.join(tmpDir(), 'out'))).toBe(false);
    });
});


describe('runAnalyze', () => {
    let TSCONFIG = {
        compilerOptions: { lib: ['esnext'], module: 'esnext', moduleResolution: 'bundler', noEmit: true, skipLibCheck: true, strict: true, target: 'esnext', types: [] as string[] },
        include: ['src']
    },
        JSON_PARSE_SOURCE = 'export function b(x: string): unknown { return JSON.parse(x); }\n',
        exits: number[],
        fixtureDir: string;

    function writeProject(guard: Record<string, unknown> | undefined, source: string): string {
        fixtureDir = createFixtureDir('.fixture-analyze-');

        let tsconfig: Record<string, unknown> = { ...TSCONFIG };

        if (guard !== undefined) {
            tsconfig['tsc-guard'] = guard;
        }

        fs.writeFileSync(path.join(fixtureDir, 'tsconfig.json'), JSON.stringify(tsconfig));
        fs.mkdirSync(path.join(fixtureDir, 'src'), { recursive: true });
        fs.writeFileSync(path.join(fixtureDir, 'src', 'a.ts'), source);

        return path.join(fixtureDir, 'tsconfig.json');
    }

    beforeEach(() => {
        exits = [];
        vi.spyOn(console, 'error').mockImplementation(() => {});
        mockExit(exits, 'analyze-test');
    });

    afterEach(() => {
        vi.restoreAllMocks();

        if (fixtureDir) {
            fs.rmSync(fixtureDir, { force: true, recursive: true });
        }
    });

    it('exits 1 on a rejected legacy config key', () => {
        let tsconfig = writeProject({ channels: { exceptions: {} } }, 'export function b(): void {}\n');

        expect(() => runAnalyze(tsconfig)).toThrow(/process\.exit/);
        expect(exits).toContain(1);
    });

    it('exits 1 when a finding belongs to an error-severity channel', () => {
        let tsconfig = writeProject({ exceptions: { report: 'all', severity: 'error' } }, JSON_PARSE_SOURCE);

        expect(() => runAnalyze(tsconfig)).toThrow(/process\.exit/);
        expect(exits).toContain(1);
    });

    it('does not exit when the only findings are in a warn-severity channel', () => {
        let tsconfig = writeProject({ exceptions: { report: 'all', severity: 'warn' } }, JSON_PARSE_SOURCE);

        expect(() => runAnalyze(tsconfig)).not.toThrow();
        expect(exits).toEqual([]);
    });

    it('prints nothing and does not exit when the analysis finds nothing', () => {
        let tsconfig = writeProject({ loc: {} }, 'export let x = 0;\n');

        expect(() => runAnalyze(tsconfig)).not.toThrow();
        expect(exits).toEqual([]);
        expect(console.error).not.toHaveBeenCalled();
    });

    it('reports a failed analysis and exits 1', () => {
        let tsconfig = writeProject({ loc: {} }, 'export let x = 0;\n');

        fs.writeFileSync(tsconfig, JSON.stringify({ ...TSCONFIG, compilerOptions: { target: 'bogus' }, 'tsc-guard': { loc: {} } }));

        expect(() => runAnalyze(tsconfig)).toThrow(/process\.exit/);
        expect(exits).toEqual([1]);
        expect(vi.mocked(console.error).mock.calls.some(([line]) => String(line).includes('analyze failed'))).toBe(true);
    });

    it('exits 1 on a file of 1000 LOC or more', () => {
        let tsconfig = writeProject({ loc: {} }, 'export let x = 0;\n'.repeat(1000));

        expect(() => runAnalyze(tsconfig)).toThrow(/process\.exit/);
        expect(exits).toContain(1);
    });

    it('warns without exiting on a file of 800 to 999 LOC', () => {
        let tsconfig = writeProject({ loc: {} }, 'export let x = 0;\n'.repeat(800));

        expect(() => runAnalyze(tsconfig)).not.toThrow();
        expect(exits).toEqual([]);
        expect(vi.mocked(console.error).mock.calls.some(([line]) => String(line).includes('800 LOC is a soft limit'))).toBe(true);
    });

    it('warns without exiting when the crap channel has no coverage file', () => {
        let tsconfig = writeProject({ crap: {} }, 'export function b(): void {}\n');

        expect(() => runAnalyze(tsconfig)).not.toThrow();
        expect(exits).toEqual([]);
        expect(vi.mocked(console.error).mock.calls.some(([line]) => String(line).includes('CRAP was not checked'))).toBe(true);
    });

    it('stays inert (no exit) when the tsconfig declares no tsc-guard config', () => {
        let tsconfig = writeProject(undefined, 'export function b(): void {}\n');

        expect(() => runAnalyze(tsconfig)).not.toThrow();
        expect(exits).toEqual([]);
    });
});


describe('diagnostics', () => {
    let tmpDir = useTmpDir('tsc-diag-');

    it('flatten concatenates a nested messageChain with indentation', () => {
        let diagnostic: Diagnostic = {
            category: DiagnosticCategory.Error,
            code: 2322,
            end: 5,
            messageChain: [
                {
                    category: DiagnosticCategory.Error,
                    code: 2322,
                    end: 5,
                    messageChain: [
                        { category: DiagnosticCategory.Error, code: 2322, end: 5, pos: 0, text: 'Leaf detail.' }
                    ],
                    pos: 0,
                    text: 'Child reason.'
                }
            ],
            pos: 0,
            text: 'Top level error.'
        },
            result = flatten(diagnostic);

        expect(result).toContain('Top level error.');
        expect(result).toContain('\n  Child reason.');
        expect(result).toContain('\n    Leaf detail.');
    });

    it('format renders a fileless diagnostic without a location header', () => {
        let diagnostic: Diagnostic = {
            category: DiagnosticCategory.Error,
            code: 1234,
            end: 0,
            pos: 0,
            text: 'Global failure.'
        },
            clean = format([diagnostic], tmpDir()).replace(ANSI_REGEX, '');

        expect(clean).toContain('error TS1234: Global failure.');
        expect(clean).not.toContain(':1:1');
    });

    it('format places a caret underline under the offending source range', () => {
        let source = 'const a = 1;\nconst bad = 2;\n',
            sourcePath = path.join(tmpDir(), 'source.ts'),
            pos = source.indexOf('bad');

        fs.writeFileSync(sourcePath, source);

        let diagnostic: Diagnostic = {
            category: DiagnosticCategory.Error,
            code: 2451,
            end: pos + 3,
            fileName: sourcePath as Diagnostic['fileName'],
            pos,
            text: 'Cannot redeclare block-scoped variable.'
        },
            clean = format([diagnostic], tmpDir()).replace(ANSI_REGEX, '');

        expect(clean).toContain('source.ts:2:7');
        expect(clean).toContain('const bad = 2;');
        expect(clean).toContain('~~~');
    });

    it('maps a transformed diagnostic back to the original source location', () => {
        let source = 'const value: string = 1;\n',
            prefix = 'const generatedA = 1;\nconst generatedB = 2;\n',
            sourcePath = path.join(tmpDir(), 'source.ts'),
            pos = prefix.length + source.indexOf('1'),
            mapping = sourcemap.buildGeneration(source, [{ end: 0, newText: prefix, start: 0 }]),
            diagnostic: Diagnostic = {
                category: DiagnosticCategory.Error,
                code: 2322,
                end: pos + 1,
                fileName: sourcePath as Diagnostic['fileName'],
                pos,
                text: 'Type number is not assignable to type string.'
            };

        fs.writeFileSync(sourcePath, source);

        let transformed = new Map([[sourcePath.replace(BACKSLASH_REGEX, '/'), { code: prefix + source, mapping: { generations: [mapping] } }]]),
            clean = format([diagnostic], tmpDir(), transformed).replace(ANSI_REGEX, '');

        expect(clean).toContain('source.ts:1:23');
        expect(clean).toContain('const value: string = 1;');
    });
});
