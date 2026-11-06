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

    it('is off unless configured', () => {
        expect(analyzeFixture({ 'a.ts': lines(1000) }, { channels: {} })).toEqual([]);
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
