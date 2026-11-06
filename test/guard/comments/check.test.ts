import { describe, expect, it } from 'vitest';

import { analyzeFixture } from '../harness';
import { configFromObject } from '~/guard/kernel/config';


function lines(source: string, options: Record<string, unknown> = {}): number[] {
    return run(source, options).map((d) => d.location.line);
}

// The grouping cases are written against a one-line max; the default has its own test
function run(source: string, options: Record<string, unknown> = {}, file = 'a.ts') {
    return analyzeFixture({ [file]: source }, { channels: { comments: { max: 1, ...options } } });
}


describe('comments — grouping', () => {
    it('allows a one-line comment and flags a two-line // group', () => {
        expect(lines('// one\nlet a = 1;\n')).toEqual([]);
        expect(lines('let a = 1;\n\n// one\n// two\nlet b = a;\n')).toEqual([3]);
    });

    it('splits // groups at a blank line or code', () => {
        expect(lines('// one\n\n// two\nlet a = 1;\n// three\nlet b = a;\n')).toEqual([]);
    });

    it('counts a trailing // as its own one-line group', () => {
        expect(lines('let a = 1; // one\n// two\nlet b = a; // three\n')).toEqual([]);
    });

    it('counts each block comment as its own group by its lines', () => {
        expect(lines('/* one */\n/* two */\nlet a = 1;\n')).toEqual([]);
        expect(lines('let a = 1;\n/*\n * one\n */\nlet b = a;\n')).toEqual([2]);
        expect(lines('/** one */\nlet a = 1;\n/**\n * one\n * two\n */\nlet b = a;\n')).toEqual([3]);
    });

    it('anchors at the group and reports its size and the max', () => {
        let diags = run('let a = 1;\n    // one\n    // two\n    // three\nlet b = a;\n');

        expect(diags).toHaveLength(1);
        expect(diags[0]!.location.line).toBe(2);
        expect(diags[0]!.location.column).toBe(5);
        expect(diags[0]!.message).toBe('comment spans 3 lines; the max is 1. Cut the comment or move the rationale to the commit message.');
    });
});

describe('comments — options', () => {
    let source = '// one\n// two\nlet a = 1;\n/**\n * one\n * two\n */\nlet b = a;\n';

    it('defaults max to 3', () => {
        let diags = analyzeFixture({ 'a.ts': '// one\n// two\n// three\nlet a = 1;\n\n// one\n// two\n// three\n// four\nlet b = a;\n' }, { channels: { comments: {} } });

        expect(diags.map((d) => d.location.line)).toEqual([6]);
        expect(diags[0]!.message).toBe('comment spans 4 lines; the max is 3. Cut the comment or move the rationale to the commit message.');
    });

    it('raises the limit with max', () => {
        expect(lines(source, { max: 2 })).toEqual([4]);
        expect(lines(source, { max: 4 })).toEqual([]);
    });

    it('skips JSDoc blocks with exclude: ["jsdoc"], but not plain blocks', () => {
        expect(lines(source, { exclude: ['jsdoc'] })).toEqual([1]);
        expect(lines('/*\n * one\n */\nlet a = 1;\n', { exclude: ['jsdoc'] })).toEqual([1]);
    });

    it('rejects an invalid max or exclude', () => {
        expect(() => configFromObject({ comments: { max: 0 } }, '/')).toThrow(/comments\.max must be a positive integer/);
        expect(() => configFromObject({ comments: { max: 1.5 } }, '/')).toThrow(/comments\.max must be a positive integer/);
        expect(() => configFromObject({ comments: { exclude: ['block'] } }, '/')).toThrow(/comments\.exclude must be an array of "jsdoc"/);
        expect(() => configFromObject({ comments: { min: 1 } }, '/')).toThrow(/comments\.min is not a supported option/);
    });

    it('is off unless configured', () => {
        expect(analyzeFixture({ 'a.ts': source }, { channels: {} })).toEqual([]);
    });
});

describe('comments — ignored comments', () => {
    it('ignores the shebang and triple-slash directives', () => {
        expect(lines('#!/usr/bin/env node\n/// <reference types="node" />\n/// <reference lib="dom" />\nlet a = 1;\n')).toEqual([]);
    });

    it('does not count @ts- and lint pragmas, which split a group', () => {
        let source = [
            '// one',
            '// @ts-expect-error',
            '// oxlint-disable-next-line no-console',
            '// eslint-disable-next-line',
            '/* eslint-disable */',
            '/* oxlint-enable */',
            '// two',
            'let a: number = "";',
        ].join('\n');

        expect(lines(source)).toEqual([]);
    });
});

describe('comments — scanning', () => {
    it('ignores comment markers inside string literals', () => {
        expect(lines('let a = "// x\\n// y", b = \'/* x\\n */\';\n')).toEqual([]);
    });

    it('ignores comment markers inside template literals and their substitutions', () => {
        let source = [
            'let a = 1;',
            'let b = `// one',
            '// two ${a /* real */} /* not',
            '*/ ${`// nested ${a}`} //`;',
        ].join('\n');

        expect(lines(source)).toEqual([]);
    });

    it('finds real comments inside template substitutions', () => {
        expect(lines('let a = 1;\nlet b = `x${\n    // one\n    // two\n    a\n}y`;\n')).toEqual([3]);
    });

    it('ignores comment markers inside regex literals, but not after a division', () => {
        expect(lines('let a = /\\/\\/[/*]x/g, b = /[//]/;\nlet c = 4 / 2 / 1;\n')).toEqual([]);
        expect(lines('let a = 4 / 2;\n// one\n// two\nlet b = a;\n')).toEqual([2]);
    });

    it('ignores comment markers inside JSX text and attributes', () => {
        let source = [
            'declare namespace JSX { interface IntrinsicElements { [k: string]: unknown } }',
            'let a = <a href="//x">',
            '    https://example.com // not',
            '    /* not',
            '    either */',
            '    {/* one */}',
            '</a>;',
            '// one',
            '// two',
            'export { a };',
        ].join('\n');

        expect(run(source, {}, 'a.tsx').map((d) => d.location.line)).toEqual([8]);
    });
});
