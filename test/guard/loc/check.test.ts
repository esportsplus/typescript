import { describe, expect, it } from 'vitest';

import { analyzeFixture } from '../harness';
import { configFromObject, severityOf } from '~/guard/kernel/config';

import loc from '~/guard/loc/check';


function lines(n: number): string {
    return 'export let x = 0;\n'.repeat(n);
}

function run(sources: Record<string, string>, severity = 'error') {
    return analyzeFixture(sources, { channels: { loc: { severity } } });
}


describe('loc — line count', () => {
    it('counts physical lines, ignoring a trailing newline', () => {
        expect(loc.count('')).toBe(0);
        expect(loc.count('a')).toBe(1);
        expect(loc.count('a\n')).toBe(1);
        expect(loc.count('a\nb')).toBe(2);
        expect(loc.count('a\n\n')).toBe(2);
    });
});

describe('loc — thresholds', () => {
    it('reports nothing below 800 LOC', () => {
        expect(run({ 'a.ts': lines(799) })).toEqual([]);
    });

    it('warns from 800 to 999 LOC', () => {
        let at = run({ 'a.ts': lines(800) }),
            below = run({ 'a.ts': lines(999) });

        expect(at).toHaveLength(1);
        expect(at[0]!.severity).toBe('warn');
        expect(at[0]!.message).toMatch(/500 LOC or less per file is the target, 800 LOC is a soft limit and we recommend refactoring/);
        expect(below[0]!.severity).toBe('warn');
    });

    it('errors at 1000 LOC or more', () => {
        let diags = run({ 'a.ts': lines(1000) });

        expect(diags).toHaveLength(1);
        expect(diags[0]!.severity).toBe('error');
        expect(diags[0]!.message).toMatch(/1000 LOC/);
        expect(diags[0]!.location.line).toBe(1);
    });

    it('reads the default messages', () => {
        expect(run({ 'a.ts': lines(800) })[0]!.message).toBe('file has 800 LOC; 500 LOC or less per file is the target, 800 LOC is a soft limit and we recommend refactoring.');
        expect(run({ 'a.ts': lines(1000) })[0]!.message).toBe('file has 1000 LOC; 1000 LOC is the hard limit and fails the build. 500 LOC or less per file is the target, split this file.');
    });

    it('is off unless configured', () => {
        expect(analyzeFixture({ 'a.ts': lines(1000) }, { channels: {} })).toEqual([]);
    });
});

describe('loc — configured limits', () => {
    let limits = (options: Record<string, unknown>, n: number) => analyzeFixture({ 'a.ts': lines(n) }, { channels: { loc: options } });

    it('uses the top-level target, warn and error for TS/JS files', () => {
        let options = { error: 30, target: 10, warn: 20 };

        expect(limits(options, 19)).toEqual([]);
        expect(limits(options, 20)[0]!.message).toBe('file has 20 LOC; 10 LOC or less per file is the target, 20 LOC is a soft limit and we recommend refactoring.');
        expect(limits(options, 30)[0]!.message).toBe('file has 30 LOC; 30 LOC is the hard limit and fails the build. 10 LOC or less per file is the target, split this file.');
        expect(limits(options, 30)[0]!.severity).toBe('error');
    });

    it('underlines the whole file when it has no newline', () => {
        let source = 'export let x = 0;',
            [finding] = analyzeFixture({ 'a.ts': source }, { channels: { loc: { error: 2, target: 1, warn: 1 } } });

        expect(finding!.location.end).toBe(source.length);
        expect(finding!.severity).toBe('warn');
    });

    it('fills the unset limits from the defaults', () => {
        expect(limits({ warn: 600 }, 600)[0]!.message).toBe('file has 600 LOC; 500 LOC or less per file is the target, 600 LOC is a soft limit and we recommend refactoring.');
    });
});

describe('loc — limits config', () => {
    let parse = (options: Record<string, unknown>) => configFromObject({ loc: options }, '/');

    it('accepts target <= warn < error', () => {
        expect(parse({ error: 1000, target: 500, warn: 800 }).channels['loc']!.options).toEqual({ error: 1000, target: 500, warn: 800 });
        expect(() => parse({ error: 2, target: 1, warn: 1 })).not.toThrow();
        expect(() => parse({ error: null, target: null, warn: null })).not.toThrow();
    });

    it('rejects a non-integer or non-positive limit', () => {
        expect(() => parse({ target: 0 })).toThrow('analyze config: loc.target must be a positive integer');
        expect(() => parse({ warn: 1.5 })).toThrow('analyze config: loc.warn must be a positive integer');
        expect(() => parse({ error: '1000' })).toThrow('analyze config: loc.error must be a positive integer');
    });

    it('rejects warn >= error with the numbers', () => {
        expect(() => parse({ error: 800, warn: 800 })).toThrow('analyze config: loc.warn (800) must be less than loc.error (800)');
        expect(() => parse({ warn: 1200 })).toThrow('analyze config: loc.warn (1200) must be less than loc.error (1000)');
    });

    it('rejects target > warn with the numbers', () => {
        expect(() => parse({ target: 900 })).toThrow('analyze config: loc.target (900) must be at most loc.warn (800)');
    });

    it('rejects an unknown option', () => {
        expect(() => parse({ soft: 800 })).toThrow('analyze config: loc.soft is not a supported option');
    });
});

describe('loc — line width', () => {
    let width = (source: string, options: Record<string, unknown> = {}) => analyzeFixture({ 'a.ts': source }, { channels: { loc: options } });

    it('defaults the width to 120 characters and errors on each wider line, at the line', () => {
        let diags = width(`let a = 1;\n// ${'x'.repeat(117)}\n// ${'x'.repeat(118)}\nlet b = '${'y'.repeat(200)}';\n`);

        expect(diags.map((d) => [d.location.line, d.location.column, d.severity, d.message])).toEqual([
            [3, 1, 'error', 'line is 121 characters wide; 120 is the max. Wrap or shorten it.'],
            [4, 1, 'error', 'line is 211 characters wide; 120 is the max. Wrap or shorten it.'],
        ]);
        expect(diags[0]!.location.pos).toBe(11 + 121);
        expect(diags[0]!.location.end - diags[0]!.location.pos).toBe(121);
    });

    it('uses the configured width', () => {
        expect(width('let ab = 1;\nlet a = 1;\n', { width: 10 }).map((d) => d.location.line)).toEqual([1]);
    });

    it('counts characters, not UTF-16 units, and ignores a CRLF line ending', () => {
        expect(width(`// ${'😀'.repeat(7)}\r\nlet a = 1;\r\n`, { width: 10 })).toEqual([]);
        expect(width(`// ${'😀'.repeat(8)}\r\nlet a = 1;\r\n`, { width: 10 }).map((d) => d.message)).toEqual([
            'line is 11 characters wide; 10 is the max. Wrap or shorten it.',
        ]);
    });

    it('checks the last line without a trailing newline', () => {
        expect(width('let a = 1;\nlet abc = 1;', { width: 11 }).map((d) => d.location.line)).toEqual([2]);
    });

    it('reports the LOC finding first, then the wide lines', () => {
        let diags = width('let abc = 1;\n'.repeat(3), { error: 3, target: 1, warn: 2, width: 11 });

        expect(diags.map((d) => d.message.slice(0, 12))).toEqual(['file has 3 L', 'line is 12 c', 'line is 12 c', 'line is 12 c']);
    });

    it('rejects a non-integer or non-positive width', () => {
        expect(() => configFromObject({ loc: { width: 0 } }, '/')).toThrow('analyze config: loc.width must be a positive integer');
        expect(() => configFromObject({ loc: { width: 1.5 } }, '/')).toThrow('analyze config: loc.width must be a positive integer');
    });

    it('reports wide lines at widthSeverity, leaving the LOC finding at its own level', () => {
        let diags = width('let abc = 1;\n'.repeat(3), { error: 3, target: 1, warn: 2, width: 11, widthSeverity: 'warn' });

        expect(diags.map((d) => d.severity)).toEqual(['error', 'warn', 'warn', 'warn']);
    });

    it('rejects a widthSeverity other than error, warn or info', () => {
        expect(() => configFromObject({ loc: { widthSeverity: 'off' } }, '/'))
            .toThrow('analyze config: loc.widthSeverity must be "error", "warn", or "info"');
    });
});

describe('loc — effective severity', () => {
    let error = { channel: 'loc', location: { column: 1, end: 0, fileName: '/a.ts', line: 1, pos: 0 }, message: '', related: [], severity: 'error' as const },
        warn = { ...error, severity: 'warn' as const };

    it('keeps the finding\'s own level under an error channel', () => {
        let config = configFromObject({ loc: {} }, '/');

        expect(severityOf(error, config)).toBe('error');
        expect(severityOf(warn, config)).toBe('warn');
    });

    it('caps the finding\'s level at the channel\'s severity', () => {
        let config = configFromObject({ loc: { severity: 'warn' } }, '/');

        expect(severityOf(error, config)).toBe('warn');
        expect(severityOf(warn, config)).toBe('warn');
    });

    it('falls back to the channel severity for a finding without its own', () => {
        let config = configFromObject({ async: { severity: 'warn' } }, '/');

        expect(severityOf({ ...error, channel: 'async', severity: undefined }, config)).toBe('warn');
    });
});
