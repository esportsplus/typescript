import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { API } from 'typescript/sync';
import { build, main } from '~/cli/tsc';
import { captureErrors, hasPrefixedError, mockExit, useTmpDir } from './fixtures';
import lint from '~/cli/lint';

import fs from 'fs';
import os from 'os';
import path from 'path';


type OxlintConfig = {
    extends?: string | string[];
    rules?: Record<string, string>;
};


const CLEAN_SOURCE = 'export let value = 1;\n';

const COMPILER_OPTIONS = {
    module: 'esnext',
    moduleResolution: 'bundler',
    outDir: './build',
    rootDir: './src',
    skipLibCheck: true,
    strict: true,
    target: 'esnext',
    types: []
};

const DEFAULT_PATTERNS = ['**/node_modules/**', '.esportsplus-tsc-*/**', 'test/**/fixtures/**', 'test/.*/**'];

const EXIT_REGEX = /process\.exit/;

const SHARED_CONFIG = path.resolve(import.meta.dirname, '../../oxlintrc.json').replace(/\\/g, '/');

const UNEXTENDED = 'does not extend';

const VIOLATING_SOURCE = 'debugger;\n\nexport let value = 1;\n';


function sources(dir: string): string[] {
    return [path.join(dir, 'src', 'index.ts')];
}

// Runs the CLI as `esportsplus-tsc <args>`, resolving the code it exits with
function runMain(exited: Promise<number>, ...args: string[]): Promise<number> {
    process.argv = [process.execPath, 'esportsplus-tsc', ...args];
    main();

    return exited;
}

function writeConfig(dir: string, name: string, config: OxlintConfig): string {
    let file = path.join(dir, name);

    fs.writeFileSync(file, JSON.stringify(config));

    return file;
}

function writeProject(dir: string, source: string): string {
    let tsconfigPath = path.join(dir, 'tsconfig.json');

    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src', 'index.ts'), source);
    fs.writeFileSync(tsconfigPath, JSON.stringify({ compilerOptions: COMPILER_OPTIONS, include: ['src'] }));

    return tsconfigPath;
}


// Fixtures live in the OS temp dir: under this repo, its .gitignore could hide them from oxlint.
// vitest.config.ts turns the lint off for every other suite
describe('lint', () => {
    let api: API,
        exits: number[],
        originalArgv: string[],
        tmpDir = useTmpDir('tsc-lint-');

    beforeAll(() => {
        api = new API({ cwd: os.tmpdir() });
    });

    afterAll(() => {
        api.close();
    });

    beforeEach(() => {
        exits = [];
        originalArgv = process.argv;
        vi.stubEnv('ESPORTSPLUS_LINT', '1');
    });

    afterEach(() => {
        process.argv = originalArgv;
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    describe('through build', () => {
        beforeEach(() => {
            mockExit(exits, 'lint-test');
        });

        it('fails the build on a shared-config violation when the project has no config of its own', async () => {
            let tsconfigPath = writeProject(tmpDir(), VIOLATING_SOURCE);

            await expect(build(tsconfigPath, [], api, true)).rejects.toThrow(EXIT_REGEX);

            expect(exits).toEqual([1]);
        });

        it('passes when a local config extends the shared one and turns the violated rule off', async () => {
            let tsconfigPath = writeProject(tmpDir(), VIOLATING_SOURCE),
                errors = captureErrors();

            writeConfig(tmpDir(), '.oxlintrc.json', { extends: [SHARED_CONFIG], rules: { 'no-debugger': 'off' } });

            await expect(build(tsconfigPath, [], api, true)).rejects.toThrow(EXIT_REGEX);

            expect(exits).toEqual([0]);
            expect(hasPrefixedError(errors, UNEXTENDED)).toBe(false);
        });

        it('lints after emitting, ignoring the outDir', async () => {
            let tsconfigPath = writeProject(tmpDir(), CLEAN_SOURCE);

            fs.mkdirSync(path.join(tmpDir(), 'build'));
            fs.writeFileSync(path.join(tmpDir(), 'build', 'stale.ts'), VIOLATING_SOURCE);

            await expect(build(tsconfigPath, [], api)).rejects.toThrow(EXIT_REGEX);

            expect(exits).toEqual([0]);
            expect(fs.existsSync(path.join(tmpDir(), 'build', 'index.js'))).toBe(true);
        });

        it('lints only the top-level paths the project compiles', async () => {
            let tsconfigPath = writeProject(tmpDir(), CLEAN_SOURCE);

            fs.mkdirSync(path.join(tmpDir(), 'test'));
            fs.writeFileSync(path.join(tmpDir(), 'test', 'index.test.ts'), VIOLATING_SOURCE);
            fs.writeFileSync(path.join(tmpDir(), 'vitest.config.ts'), VIOLATING_SOURCE);

            await expect(build(tsconfigPath, [], api, true)).rejects.toThrow(EXIT_REGEX);

            expect(exits).toEqual([0]);
        });

        it('ignores an emit mirror a killed build left in the root', async () => {
            let tsconfigPath = writeProject(tmpDir(), CLEAN_SOURCE);

            fs.mkdirSync(path.join(tmpDir(), '.esportsplus-tsc-stale'));
            fs.writeFileSync(path.join(tmpDir(), '.esportsplus-tsc-stale', 'index.ts'), VIOLATING_SOURCE);

            expect(await lint.run(tsconfigPath, undefined, [...sources(tmpDir()), path.join(tmpDir(), '.esportsplus-tsc-stale', 'index.ts')])).toBe(0);
        });

        it('ends a failed emit with its code without linting', async () => {
            let tsconfigPath = writeProject(tmpDir(), CLEAN_SOURCE),
                errors = captureErrors();

            // A file where the outDir goes fails the write; the unextended config warns if it is linted
            fs.writeFileSync(path.join(tmpDir(), 'build'), '');
            writeConfig(tmpDir(), 'oxlintrc.json', { rules: {} });
            vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

            await expect(build(tsconfigPath, [], api)).rejects.toThrow(EXIT_REGEX);

            expect(exits).toHaveLength(1);
            expect(exits[0]).not.toBe(0);
            expect(hasPrefixedError(errors, UNEXTENDED)).toBe(false);
        });

        it('reports nothing from the lint when the types fail', async () => {
            let tsconfigPath = writeProject(tmpDir(), 'export const broken: number = "text";\n\ndebugger;\n'),
                errors = captureErrors(),
                write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

            await expect(build(tsconfigPath, [], api, true)).rejects.toThrow(EXIT_REGEX);

            expect(exits).toEqual([1]);
            expect(errors.join('\n')).toContain('TS2322');
            expect(write.mock.calls.flat().join('')).not.toContain('debugger');
        });

        it('skips the lint under ESPORTSPLUS_LINT=0', async () => {
            let tsconfigPath = writeProject(tmpDir(), VIOLATING_SOURCE);

            vi.stubEnv('ESPORTSPLUS_LINT', '0');

            await expect(build(tsconfigPath, [], api, true)).rejects.toThrow(EXIT_REGEX);

            expect(exits).toEqual([0]);
        });
    });

    describe('through main, when tsc.js runs the compile', () => {
        let exited: Promise<number>;

        beforeEach(() => {
            exited = new Promise((resolve) => {
                vi.spyOn(process, 'exit').mockImplementation(((code?: number): void => {
                    resolve(code ?? 0);
                }) as typeof process.exit);
            });
        });

        it('lints a forwarded --noEmit build once tsc.js passes', async () => {
            let tsconfigPath = writeProject(tmpDir(), VIOLATING_SOURCE);

            expect(await runMain(exited, '-p', tsconfigPath, '--strict', '--noEmit')).toBe(1);
        });

        it('lints a forwarded emitting build once tsc.js passes', async () => {
            expect(await runMain(exited, '-p', writeProject(tmpDir(), CLEAN_SOURCE), '--strict')).toBe(0);
            expect(fs.existsSync(path.join(tmpDir(), 'build', 'index.js'))).toBe(true);
        });

        it('ends with the code of a failed compile, without linting', async () => {
            let errors = captureErrors(),
                tsconfigPath = writeProject(tmpDir(), 'export const broken: number = "text";\n');

            writeConfig(tmpDir(), 'oxlintrc.json', { rules: {} });
            vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

            expect(await runMain(exited, '-p', tsconfigPath, '--strict')).not.toBe(0);
            expect(hasPrefixedError(errors, UNEXTENDED)).toBe(false);
        });

        // tsc.js stops at once on a missing project, even in watch mode
        it('does not lint a watch run', async () => {
            expect(await runMain(exited, '-p', path.join(tmpDir(), 'missing.json'), '--watch')).not.toBe(0);
        });

        it('does not lint an informational run', async () => {
            expect(await runMain(exited, '-p', writeProject(tmpDir(), VIOLATING_SOURCE), '--version')).toBe(0);
        });
    });

    it('warns when the local config does not extend the shared one, and lints with it', async () => {
        let tsconfigPath = writeProject(tmpDir(), CLEAN_SOURCE),
            errors = captureErrors();

        writeConfig(tmpDir(), 'oxlintrc.json', { rules: {} });

        expect(await lint.run(tsconfigPath, undefined, sources(tmpDir()))).toBe(0);
        expect(hasPrefixedError(errors, UNEXTENDED)).toBe(true);
    });

    it('prints warnings without failing the build', async () => {
        let tsconfigPath = writeProject(tmpDir(), VIOLATING_SOURCE);

        writeConfig(tmpDir(), '.oxlintrc.json', { extends: [SHARED_CONFIG], rules: { 'no-debugger': 'warn' } });

        expect(await lint.run(tsconfigPath, undefined, sources(tmpDir()))).toBe(0);
    });

    it('leaves no output behind once it is reported or cancelled', async () => {
        let tsconfigPath = writeProject(tmpDir(), CLEAN_SOURCE),
            logs = path.join(tmpDir(), 'logs');

        fs.mkdirSync(logs);
        vi.spyOn(os, 'tmpdir').mockReturnValue(logs);

        await lint.start(tsconfigPath, undefined, sources(tmpDir())).finish();
        await lint.start(tsconfigPath, undefined, sources(tmpDir())).cancel();

        await expect.poll(() => fs.readdirSync(logs)).toEqual([]);
    });

    it('skips the lint when the project compiles nothing under its root', async () => {
        let tsconfigPath = writeProject(tmpDir(), VIOLATING_SOURCE);

        expect(await lint.run(tsconfigPath, undefined, [])).toBe(0);
    });

    it('fails with a prefixed error when oxlint cannot be spawned', async () => {
        let errors = captureErrors(),
            root = path.join(tmpDir(), 'missing');

        expect(await lint.run(path.join(root, 'tsconfig.json'), undefined, [path.join(root, 'src', 'index.ts')])).toBe(1);
        expect(hasPrefixedError(errors, 'lint failed to start')).toBe(true);
    });

    it('loads the shared plugins from a package installed without its dependencies beside it', async () => {
        let installed = path.join(tmpDir(), 'node_modules', '@esportsplus', 'typescript');

        fs.mkdirSync(installed, { recursive: true });
        fs.copyFileSync(SHARED_CONFIG, path.join(installed, 'oxlintrc.json'));
        fs.symlinkSync(path.resolve(import.meta.dirname, '../../build'), path.join(installed, 'build'), 'junction');
        writeConfig(tmpDir(), 'oxlintrc.json', { extends: ['./node_modules/@esportsplus/typescript/oxlintrc.json'] });

        let tsconfigPath = writeProject(tmpDir(), CLEAN_SOURCE);

        expect(await lint.run(tsconfigPath, undefined, sources(tmpDir()))).toBe(0);
    });

    it('prefers oxlintrc.local.json over a published oxlintrc.json beside it', async () => {
        let tsconfigPath = writeProject(tmpDir(), VIOLATING_SOURCE),
            errors = captureErrors();

        writeConfig(tmpDir(), 'oxlintrc.json', { extends: [SHARED_CONFIG] });
        writeConfig(tmpDir(), 'oxlintrc.local.json', { extends: ['./oxlintrc.json'], rules: { 'no-debugger': 'off' } });

        expect(await lint.run(tsconfigPath, undefined, sources(tmpDir()))).toBe(0);
        expect(hasPrefixedError(errors, UNEXTENDED)).toBe(false);
    });
});


describe('extendsShared', () => {
    let tmpDir = useTmpDir('tsc-lint-extends-');

    it('follows a chain of extends to the shared config', () => {
        writeConfig(tmpDir(), 'base.json', { extends: [SHARED_CONFIG] });

        let local = writeConfig(tmpDir(), 'local.json', { extends: './base.json' });

        expect(lint.extendsShared(local)).toBe(true);
    });

    it('is false for a config whose chain never reaches it', () => {
        writeConfig(tmpDir(), 'base.json', { rules: {} });

        let local = writeConfig(tmpDir(), 'local.json', { extends: ['./base.json'] });

        expect(lint.extendsShared(local)).toBe(false);
    });
});


describe('ignorePatterns', () => {
    let root = path.resolve('project');

    it('ignores build when no outDir is set', () => {
        expect(lint.ignorePatterns(root, undefined)).toEqual([...DEFAULT_PATTERNS, 'build/**']);
    });

    it('ignores a nested outDir by its path from the root', () => {
        let outDir = path.join(root, 'dist', 'esm');

        expect(lint.ignorePatterns(root, outDir)).toEqual([...DEFAULT_PATTERNS, 'dist/esm/**']);
    });

    it('ignores no outDir at or above the root', () => {
        expect(lint.ignorePatterns(root, root)).toEqual(DEFAULT_PATTERNS);
        expect(lint.ignorePatterns(root, path.resolve(root, '..', 'out'))).toEqual(DEFAULT_PATTERNS);
    });
});


describe('targets', () => {
    let root = path.resolve('project');

    it('reduces the files to their sorted, deduplicated top-level directories and files', () => {
        let files = [
            path.join(root, 'test', 'b.ts'),
            path.join(root, 'src', 'a.ts'),
            path.join(root, 'src', 'nested', 'c.ts'),
            path.join(root, 'vitest.config.ts')
        ];

        expect(lint.targets(root, files)).toEqual(['src', 'test', 'vitest.config.ts']);
    });

    it('skips files outside the root, under node_modules, and declaration files', () => {
        let files = [
            path.resolve(root, '..', 'shared', 'a.ts'),
            path.join(root, 'node_modules', 'pkg', 'index.ts'),
            path.join(root, 'src', 'node_modules', 'pkg', 'index.ts'),
            path.join(root, 'types', 'global.d.ts')
        ];

        expect(lint.targets(root, files)).toEqual([]);
    });

    it('accepts forward-slashed file names', () => {
        expect(lint.targets(root, [path.join(root, 'src', 'a.ts').replace(/\\/g, '/')])).toEqual(['src']);
    });
});
