import { describe, expect, it, vi } from 'vitest';

import { analyzeFixture } from '../harness';
import { configFromObject } from '~/guard/kernel/config';

import files from '~/guard/loc/files';
import fs from 'fs';


function lines(n: number, line = 'a {}'): string {
    return (line + '\n').repeat(n);
}

function matched(patterns: Record<string, { error: number; warn: number }>, fileName: string): string | undefined {
    return files.match(files.compile(patterns), fileName, '/project')?.pattern;
}

function run(sources: Record<string, string>, patterns: Record<string, unknown>) {
    return analyzeFixture(sources, { channels: { loc: { files: patterns } } });
}


describe('loc — file patterns', () => {
    let limits = { error: 2, warn: 1 };

    it('reads a key without glob characters or a slash as an extension', () => {
        expect(matched({ scss: limits }, '/project/src/a.scss')).toBe('scss');
        expect(matched({ '.scss': limits }, '/project/src/a.scss')).toBe('.scss');
        expect(matched({ '.module.scss': limits }, '/project/src/a.module.scss')).toBe('.module.scss');
        expect(matched({ '.module.scss': limits }, '/project/src/a.scss')).toBeUndefined();
        expect(matched({ scss: limits }, '/project/src/scss')).toBeUndefined();
    });

    it('matches a glob without a slash against the file name', () => {
        expect(matched({ '*.scss': limits }, '/project/src/deep/a.scss')).toBe('*.scss');
        expect(matched({ '*.{vert,frag}': limits }, '/project/src/a.frag')).toBe('*.{vert,frag}');
        expect(matched({ 'a?.glsl': limits }, '/project/src/ab.glsl')).toBe('a?.glsl');
        expect(matched({ '*.scss': limits }, '/project/src/a.css')).toBeUndefined();
    });

    it('matches a glob with a slash against the path from the project root', () => {
        expect(matched({ 'src/**/*.scss': limits }, '/project/src/a.scss')).toBe('src/**/*.scss');
        expect(matched({ 'src/**/*.scss': limits }, '/project/src/x/y/a.scss')).toBe('src/**/*.scss');
        expect(matched({ './src/*.scss': limits }, '/project/src/a.scss')).toBe('./src/*.scss');
        expect(matched({ 'src/*.scss': limits }, '/project/src/x/a.scss')).toBeUndefined();
        expect(matched({ 'lib/**/*.scss': limits }, '/project/src/a.scss')).toBeUndefined();
    });

    it('lets the last matching pattern win', () => {
        let patterns = { '*.scss': limits, 'src/legacy/**': limits };

        expect(matched(patterns, '/project/src/legacy/a.scss')).toBe('src/legacy/**');
        expect(matched(patterns, '/project/src/a.scss')).toBe('*.scss');
    });

    it('skips a pattern deleted by an extending config', () => {
        expect(files.compile({ '*.glsl': null, '*.scss': limits }).map((rule) => rule.pattern)).toEqual(['*.scss']);
    });
});

describe('loc — configured thresholds', () => {
    let patterns = { '*.scss': { error: 500, warn: 300 } };

    it('reports nothing below warn', () => {
        expect(run({ 'a.scss': lines(299), 'a.ts': `import './a.scss';\n` }, patterns)).toEqual([]);
    });

    it('warns from warn up to error', () => {
        let at = run({ 'a.scss': lines(300), 'a.ts': `import './a.scss';\n` }, patterns),
            below = run({ 'a.scss': lines(499), 'a.ts': `import './a.scss';\n` }, patterns);

        expect(at).toHaveLength(1);
        expect(at[0]!.severity).toBe('warn');
        expect(at[0]!.message).toBe('file has 300 LOC; 300 LOC is a soft limit for "*.scss" and we recommend refactoring.');
        expect(at[0]!.location).toMatchObject({ column: 1, line: 1, pos: 0 });
        expect(at[0]!.location.fileName).toMatch(/\/src\/a\.scss$/);
        expect(below[0]!.severity).toBe('warn');
    });

    it('errors at error or more', () => {
        let diags = run({ 'a.scss': lines(500), 'a.ts': `import './a.scss';\n` }, patterns);

        expect(diags).toHaveLength(1);
        expect(diags[0]!.severity).toBe('error');
        expect(diags[0]!.message).toBe('file has 500 LOC; 500 LOC is the hard limit for "*.scss" and fails the build. Under 300 LOC per file is the target, split this file.');
    });

    it('names the configured target in both messages', () => {
        let target = { '*.scss': { error: 500, target: 200, warn: 300 } },
            soft = run({ 'a.scss': lines(300), 'a.ts': `import './a.scss';
` }, target),
            hard = run({ 'a.scss': lines(500), 'a.ts': `import './a.scss';
` }, target);

        expect(soft[0]!.message).toBe('file has 300 LOC; 200 LOC or less per file is the target, 300 LOC is a soft limit for "*.scss" and we recommend refactoring.');
        expect(hard[0]!.message).toBe('file has 500 LOC; 500 LOC is the hard limit for "*.scss" and fails the build. 200 LOC or less per file is the target, split this file.');
    });

    it('skips an asset that cannot be read', () => {
        let readFileSync = fs.readFileSync;

        using spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
            if (String(file).endsWith('.scss')) {
                throw new Error('@esportsplus/typescript: EACCES');
            }

            return (readFileSync as (...args: unknown[]) => unknown)(file, ...rest);
        }) as typeof fs.readFileSync);

        expect(run({ 'a.scss': lines(600), 'a.ts': `import './a.scss';
` }, patterns)).toEqual([]);
        expect(spy).toHaveBeenCalled();
    });

    it('checks only files a configured pattern matches', () => {
        expect(run({ 'a.glsl': lines(600), 'a.ts': `import './a.glsl';\n` }, patterns)).toEqual([]);
    });

    it('keeps the 800/1000 TS defaults when no pattern matches', () => {
        expect(run({ 'a.ts': 'export let x = 0;\n'.repeat(799) }, patterns)).toEqual([]);
        expect(run({ 'a.ts': 'export let x = 0;\n'.repeat(800) }, patterns)[0]!.message).toMatch(/800 LOC is a soft limit/);
    });

    it('lets a TS pattern override the defaults', () => {
        let diags = run({ 'a.ts': 'export let x = 0;\n'.repeat(5) }, { '*.ts': { error: 5, warn: 3 } });

        expect(diags).toHaveLength(1);
        expect(diags[0]!.severity).toBe('error');
        expect(diags[0]!.message).toMatch(/5 LOC is the hard limit for "\*\.ts"/);
    });
});

describe('loc — pattern width', () => {
    let wide = 'a { color: purple; }\n',
        widths = (sources: Record<string, string>, loc: Record<string, unknown>) =>
            analyzeFixture(sources, { channels: { loc } }).map((d) => [d.location.fileName.split('/').pop(), d.location.line, d.message]);

    it('defaults a pattern\'s width to the top-level width', () => {
        expect(widths({ 'a.scss': wide, 'a.ts': `import './a.scss';\n` }, { files: { '*.scss': { error: 500, warn: 300 } }, width: 19 })).toEqual([
            ['a.scss', 1, 'line is 20 characters wide; 19 is the max for "*.scss". Wrap or shorten it.'],
        ]);
    });

    it('uses the pattern\'s own width for the files it matches, TS/JS included', () => {
        let loc = { files: { '*.scss': { error: 500, warn: 300, width: 17 }, 'src/b.ts': { error: 500, warn: 300, width: 5 } }, width: 20 };

        expect(widths({ 'a.scss': wide, 'a.ts': `import './a.scss';\n`, 'b.ts': 'export {};\n' }, loc)).toEqual([
            ['b.ts', 1, 'line is 10 characters wide; 5 is the max for "src/b.ts". Wrap or shorten it.'],
            ['a.scss', 1, 'line is 20 characters wide; 17 is the max for "*.scss". Wrap or shorten it.'],
        ]);
    });
});

describe('loc — files config', () => {
    let parse = (files: unknown) => configFromObject({ loc: { files } }, '/');

    it('accepts patterns mapped to { warn, error }', () => {
        let config = parse({ '*.glsl': { error: 400, warn: 200 }, '*.scss': { error: 500, warn: 300 } });

        expect(config.channels['loc']!.options).toEqual({ files: { '*.glsl': { error: 400, warn: 200 }, '*.scss': { error: 500, warn: 300 } } });
    });

    it('accepts a pattern deleted with null', () => {
        expect(() => parse({ '*.scss': null })).not.toThrow();
    });

    it('rejects a non-object files map', () => {
        expect(() => parse(['*.scss'])).toThrow(/loc\.files must be an object/);
        expect(() => parse('*.scss')).toThrow(/loc\.files must be an object/);
    });

    it('rejects a non-object entry', () => {
        expect(() => parse({ '*.scss': 300 })).toThrow(/loc\.files\["\*\.scss"\] must be an object/);
    });

    it('rejects an empty pattern', () => {
        expect(() => parse({ ' ': { error: 2, warn: 1 } })).toThrow(/non-empty/);
    });

    it('rejects a missing, non-integer or non-positive limit', () => {
        expect(() => parse({ '*.scss': { error: 500 } })).toThrow(/\.warn must be a positive integer/);
        expect(() => parse({ '*.scss': { error: 500, warn: 1.5 } })).toThrow(/\.warn must be a positive integer/);
        expect(() => parse({ '*.scss': { error: 0, warn: 1 } })).toThrow(/\.error must be a positive integer/);
        expect(() => parse({ '*.scss': { error: '500', warn: 300 } })).toThrow(/\.error must be a positive integer/);
    });

    it('rejects an unknown key', () => {
        expect(() => parse({ '*.scss': { error: 500, max: 100, warn: 300 } })).toThrow('analyze config: loc.files["*.scss"].max is not a supported option (expected "target", "warn", "error" and "width")');
    });

    it('accepts an optional positive integer width', () => {
        expect(() => parse({ '*.scss': { error: 500, warn: 300, width: 80 } })).not.toThrow();
        expect(() => parse({ '*.scss': { error: 500, warn: 300, width: null } })).not.toThrow();
        expect(() => parse({ '*.scss': { error: 500, warn: 300, width: 0 } })).toThrow('analyze config: loc.files["*.scss"].width must be a positive integer');
        expect(() => parse({ '*.scss': { error: 500, warn: 300, width: 1.5 } })).toThrow(/\.width must be a positive integer/);
    });

    it('accepts an optional target at or below warn', () => {
        expect(() => parse({ '*.scss': { error: 500, target: 300, warn: 300 } })).not.toThrow();
        expect(() => parse({ '*.scss': { error: 500, target: null, warn: 300 } })).not.toThrow();
    });

    it('rejects a non-integer or non-positive target', () => {
        expect(() => parse({ '*.scss': { error: 500, target: 0, warn: 300 } })).toThrow('analyze config: loc.files["*.scss"].target must be a positive integer');
        expect(() => parse({ '*.scss': { error: 500, target: 1.5, warn: 300 } })).toThrow(/\.target must be a positive integer/);
    });

    it('rejects target > warn', () => {
        expect(() => parse({ '*.scss': { error: 500, target: 301, warn: 300 } })).toThrow('analyze config: loc.files["*.scss"].target (301) must be at most loc.files["*.scss"].warn (300)');
    });

    it('rejects warn >= error', () => {
        expect(() => parse({ '*.scss': { error: 300, warn: 300 } })).toThrow(/warn \(300\) must be less than .*error \(300\)/);
        expect(() => parse({ '*.scss': { error: 300, warn: 500 } })).toThrow(/warn \(500\) must be less than/);
    });
});
