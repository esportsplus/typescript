import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnalyzeConfig, Diagnostic } from '~/guard/kernel/types';

import cache from '~/guard/kernel/cache';
import fs from 'fs';
import input from '~/guard/kernel/input';
import os from 'os';
import path from 'path';


const FINDING: Diagnostic = {
    channel: 'exceptions',
    location: { column: 1, end: 5, fileName: 'src/a.ts', line: 1, pos: 0 },
    message: 'finding',
    related: []
};


describe('guard/kernel/cache', () => {
    let config: AnalyzeConfig,
        files: string[],
        root: string;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-cache-'));
        fs.mkdirSync(path.join(root, 'node_modules'));
        fs.mkdirSync(path.join(root, 'src'));
        fs.writeFileSync(path.join(root, 'src/a.ts'), 'export const a = 1;');
        fs.writeFileSync(path.join(root, 'tsconfig.json'), '{}');
        config = { channels: { exceptions: { options: {}, severity: 'error' } }, projectRoot: root, tsconfigPath: path.join(root, 'tsconfig.json') };
        files = [path.join(root, 'src/a.ts')];
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        fs.rmSync(root, { force: true, recursive: true });
    });

    it('reuses the findings of an unchanged project', () => {
        let run = vi.fn(() => ({ diagnostics: [FINDING], inputs: [] }));

        expect(cache.findings(config, files, run)).toEqual([FINDING]);
        expect(cache.findings(config, files, run)).toEqual([FINDING]);
        expect(run).toHaveBeenCalledTimes(1);
        expect(fs.readdirSync(path.join(root, 'node_modules/.cache/@esportsplus/typescript/guard'))).toHaveLength(1);
    });

    it('re-runs when a file, the file set, the config or the lockfile changes', () => {
        let run = vi.fn(() => ({ diagnostics: [FINDING], inputs: [] }));

        cache.findings(config, files, run);
        fs.writeFileSync(path.join(root, 'src/a.ts'), 'export const a = 2;');
        cache.findings(config, files, run);
        fs.writeFileSync(path.join(root, 'src/b.ts'), '');
        cache.findings(config, [...files, path.join(root, 'src/b.ts')], run);
        cache.findings({ ...config, channels: { exceptions: { options: {}, severity: 'warn' } } }, [...files, path.join(root, 'src/b.ts')], run);
        fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9');
        cache.findings({ ...config, channels: { exceptions: { options: {}, severity: 'warn' } } }, [...files, path.join(root, 'src/b.ts')], run);

        expect(run).toHaveBeenCalledTimes(5);
    });

    it('re-runs when a file read outside the program changes, appears or disappears', () => {
        let asset = path.join(root, 'src/a.scss'),
            partial = path.join(root, 'src/_b.scss'),
            run = vi.fn(() => ({ diagnostics: [FINDING], inputs: [asset, partial] }));

        fs.writeFileSync(asset, 'a {}');
        cache.findings(config, files, run);
        cache.findings(config, files, run);
        fs.writeFileSync(asset, 'a {}\nb {}');
        cache.findings(config, files, run);
        fs.writeFileSync(partial, '');
        cache.findings(config, files, run);
        fs.rmSync(partial);
        cache.findings(config, files, run);

        expect(run).toHaveBeenCalledTimes(4);
    });

    it('re-runs when a file starts or stops matching a pattern input', () => {
        let page = path.join(root, 'admin.html'),
            run = vi.fn(() => ({ diagnostics: [FINDING], inputs: [input.pattern(root, '*.html')] }));

        cache.findings(config, files, run);
        cache.findings(config, files, run);
        fs.writeFileSync(page, '');
        cache.findings(config, files, run);
        cache.findings(config, files, run);
        fs.rmSync(page);
        cache.findings(config, files, run);

        expect(run).toHaveBeenCalledTimes(3);
    });

    it('re-runs when the tsconfig or a config it extends changes', () => {
        let run = vi.fn(() => ({ diagnostics: [FINDING], inputs: [] }));

        fs.writeFileSync(path.join(root, 'tsconfig.base.json'), '{}');
        fs.writeFileSync(path.join(root, 'tsconfig.json'), '{ "extends": "./tsconfig.base.json" }');
        cache.findings(config, files, run);
        cache.findings(config, files, run);
        fs.writeFileSync(path.join(root, 'tsconfig.base.json'), '{ "compilerOptions": { "strict": true } }');
        cache.findings(config, files, run);
        fs.writeFileSync(path.join(root, 'tsconfig.json'), '{ "extends": "./tsconfig.base.json", "include": ["src"] }');
        cache.findings(config, files, run);

        expect(run).toHaveBeenCalledTimes(3);
    });

    it('returns the fresh findings when the entry cannot be written', () => {
        let directory = path.join(root, 'node_modules/.cache/@esportsplus/typescript/guard'),
            rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
                throw Object.assign(new Error('@esportsplus/typescript: EBUSY: resource busy or locked'), { code: 'EBUSY' });
            }),
            run = vi.fn(() => ({ diagnostics: [FINDING], inputs: [] }));

        try {
            expect(cache.findings(config, files, run)).toEqual([FINDING]);
            expect(fs.readdirSync(directory).filter((name) => name.endsWith('.tmp'))).toEqual([]);
        }
        finally {
            rename.mockRestore();
        }
    });

    it('keeps one entry per tsconfig', () => {
        let run = vi.fn(() => ({ diagnostics: [], inputs: [] })),
            other = { ...config, tsconfigPath: path.join(root, 'tsconfig.build.json') };

        cache.findings(config, files, run);
        cache.findings(other, files, run);
        cache.findings(config, files, run);
        cache.findings(other, files, run);

        expect(run).toHaveBeenCalledTimes(2);
    });

    it('is disabled by ESPORTSPLUS_ANALYZE_CACHE=0', () => {
        let run = vi.fn(() => ({ diagnostics: [], inputs: [] }));

        vi.stubEnv('ESPORTSPLUS_ANALYZE_CACHE', '0');
        cache.findings(config, files, run);
        cache.findings(config, files, run);

        expect(run).toHaveBeenCalledTimes(2);
    });
});

describe('guard/kernel/cache stamp', () => {
    let ANALYZER: Record<string, string> = {
        'build/cache.js': 'export default {};',
        'build/constants.js': "export const PACKAGE_NAME = 'x';",
        'build/guard/kernel/analyze.js': 'export const analyze = () => [];',
        'build/guard/kernel/cache.js': 'export default {};',
        'build/guard/overlay/base/exceptions.jsonc': '{}',
        'build/jsonc.js': 'export const stripJsonc = (s) => s;',
        'build/oxlint.js': 'export default {};',
        'build/timing.js': 'export default () => () => {};',
        'build/tsconfig.js': 'export const readPlugins = () => [];',
        'package.json': '{"name":"@esportsplus/typescript","version":"1.0.0"}'
    },
        installs: string[] = [];

    // A package's files written now, every one stamped with `time`, as a fresh install writes them
    function install(time: Date, files: Record<string, string> = ANALYZER): string {
        let directory = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-stamp-'));

        installs.push(directory);

        for (let [name, content] of Object.entries(files)) {
            let file = path.join(directory, name);

            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, content);
            fs.utimesSync(file, time, time);
        }

        return path.join(directory, 'build', 'guard');
    }

    afterEach(() => {
        for (let directory of installs) {
            fs.rmSync(directory, { force: true, recursive: true });
        }

        installs = [];
    });

    it('is the same for two installs of one build written at different times', () => {
        let first = install(new Date('2026-01-01T00:00:00Z')),
            second = install(new Date('2026-06-01T12:00:00Z'));

        expect(fs.statSync(path.join(first, 'kernel/cache.js')).mtimeMs).not.toBe(fs.statSync(path.join(second, 'kernel/cache.js')).mtimeMs);
        expect(cache.stamp(second, '.js')).toBe(cache.stamp(first, '.js'));
    });

    it('changes with any file of the analyzer, a module beside it or its version', () => {
        let time = new Date('2026-01-01T00:00:00Z'),
            base = cache.stamp(install(time), '.js');

        expect(cache.stamp(install(time, { ...ANALYZER, 'build/guard/kernel/analyze.js': 'export const analyze = () => [1];' }), '.js')).not.toBe(base);
        expect(cache.stamp(install(time, { ...ANALYZER, 'build/guard/overlay/base/exceptions.jsonc': '{"a":1}' }), '.js')).not.toBe(base);
        expect(cache.stamp(install(time, { ...ANALYZER, 'build/jsonc.js': 'export const stripJsonc = (s) => s.trim();' }), '.js')).not.toBe(base);
        expect(cache.stamp(install(time, { ...ANALYZER, 'build/oxlint.js': 'export default { a: 1 };' }), '.js')).not.toBe(base);
        expect(cache.stamp(install(time, { ...ANALYZER, 'package.json': '{"name":"@esportsplus/typescript","version":"1.0.1"}' }), '.js')).not.toBe(base);
    });

    it('is the stamp a cache restored onto a fresh install of this analyzer is keyed by', () => {
        let root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-restored-')),
            run = vi.fn(() => ({ diagnostics: [FINDING], inputs: [] }));

        installs.push(root);
        fs.mkdirSync(path.join(root, 'node_modules'));
        fs.writeFileSync(path.join(root, 'a.ts'), 'export const a = 1;');

        let config: AnalyzeConfig = { channels: {}, projectRoot: root, tsconfigPath: path.join(root, 'tsconfig.json') };

        cache.findings(config, [path.join(root, 'a.ts')], run);

        let saved = path.join(root, 'saved');

        fs.cpSync(path.join(root, 'node_modules/.cache'), saved, { recursive: true });
        fs.rmSync(path.join(root, 'node_modules'), { force: true, recursive: true });
        fs.mkdirSync(path.join(root, 'node_modules'));
        fs.cpSync(saved, path.join(root, 'node_modules/.cache'), { recursive: true });

        expect(cache.findings(config, [path.join(root, 'a.ts')], run)).toEqual([FINDING]);
        expect(run).toHaveBeenCalledTimes(1);
    });
});
