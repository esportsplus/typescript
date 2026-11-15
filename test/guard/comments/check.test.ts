import { describe, expect, it } from 'vitest';

import { analyzeFixture } from '../harness';
import { configFromObject } from '~/guard/kernel/config';


function lines(source: string, options: Record<string, unknown> = {}): number[] {
    return run(source, options).map((d) => d.location.line);
}

// The grouping cases are written against a one-line max per kind; the defaults have their own test
function run(source: string, options: Record<string, unknown> = {}, file = 'a.ts') {
    return analyzeFixture({ [file]: source }, { channels: { comments: { block: 1, jsdoc: 1, line: 1, ...options } } });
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
        expect(diags[0]!.message).toBe('line comment spans 3 lines; the line max is 1. Cut the comment or move the rationale to the commit message.');
    });
});

describe('comments — limits by kind', () => {
    let source = '// one\n// two\nlet a = 1;\n/*\n * one\n */\nlet b = a;\n/**\n * one\n * two\n */\nlet c = b;\n';

    it('defaults line and block to 3 and jsdoc to 12', () => {
        let jsdoc = (n: number) => '/**\n' + ' * x\n'.repeat(n - 2) + ' */\n',
            diags = analyzeFixture({
                'a.ts': [
                    '// one\n// two\n// three\nlet a = 1;\n',
                    '// one\n// two\n// three\n// four\nlet b = a;\n',
                    '/*\n * one\n */\nlet c = b;\n',
                    '/*\n * one\n * two\n */\nlet d = c;\n',
                    jsdoc(12) + 'let e = d;\n',
                    jsdoc(13) + 'let f = e;\n',
                ].join(''),
            }, { channels: { comments: {} } });

        expect(diags.map((d) => d.message)).toEqual([
            'line comment spans 4 lines; the line max is 3. Cut the comment or move the rationale to the commit message.',
            'block comment spans 4 lines; the block max is 3. Cut the comment or move the rationale to the commit message.',
            'JSDoc block spans 13 lines; the jsdoc max is 12. Cut the comment or move the rationale to the commit message.',
        ]);
    });

    it('limits each kind on its own', () => {
        expect(lines(source, { block: 3, jsdoc: 4, line: 2 })).toEqual([]);
        expect(lines(source, { block: 3, jsdoc: 4, line: 1 })).toEqual([1]);
        expect(lines(source, { block: 2, jsdoc: 4, line: 2 })).toEqual([4]);
        expect(lines(source, { block: 3, jsdoc: 3, line: 2 })).toEqual([8]);
    });

    it('rejects an invalid limit and the removed options', () => {
        for (let kind of ['block', 'jsdoc', 'line']) {
            expect(() => configFromObject({ comments: { [kind]: 0 } }, '/')).toThrow(`comments.${kind} must be a positive integer`);
            expect(() => configFromObject({ comments: { [kind]: 1.5 } }, '/')).toThrow(`comments.${kind} must be a positive integer`);
        }

        expect(() => configFromObject({ comments: { max: 3 } }, '/')).toThrow(/comments\.max is not a supported option/);
        expect(() => configFromObject({ comments: { exclude: ['jsdoc'] } }, '/')).toThrow(/comments\.exclude is not a supported option/);
    });

    it('is off unless configured', () => {
        expect(analyzeFixture({ 'a.ts': source }, { channels: {} })).toEqual([]);
    });
});

describe('comments — edit history', () => {
    let message = 'comment narrates edit history; comments describe the code as it is. Remove it or move it to the commit message.';

    it('flags each comment that narrates its history, at the comment', () => {
        let diags = run([
            'let a = 1;',
            '    // this used to be a Map',
            '/* switched from fetch to undici */',
            'let b = a; /** no longer needed here */',
            '// v2 failed under load',
        ].join('\n'));

        expect(diags.map((d) => [d.location.line, d.location.column, d.message])).toEqual([
            [2, 5, message],
            [3, 1, message],
            [4, 12, message],
            [5, 1, message],
        ]);
    });

    it('flags history told with a subject or a past tense', () => {
        let diags = run([
            '// we used to cache this',
            'let a = 1;',
            '// moved here from utils',
            'let b = a;',
            '// no longer needed after the rewrite',
            'let c = b;',
            '// the retry was removed',
            'let d = c;',
        ].join('\n'));

        expect(diags.map((d) => d.location.line)).toEqual([1, 3, 5, 7]);
    });

    it('matches case-insensitively, inside a longer group', () => {
        expect(run('// one\n// Previously this was sync\nlet a = 1;\n', { line: 3 }).map((d) => d.message)).toEqual([message]);
    });

    it('allows comments about the code as it is', () => {
        expect(run('// array, not Map: hot path\nlet a = [1];\n/* moving average */\nlet b = a;\n')).toEqual([]);
    });

    it('allows the same words describing the code as it is', () => {
        expect(run([
            '// the key used to index the table',
            'let a = 1;',
            '// the cursor is moved to the end',
            'let b = a;',
            '// released once it is no longer used',
            'let c = b;',
        ].join('\n'))).toEqual([]);
    });

    it('ignores history phrases in strings and pragmas', () => {
        expect(run('let a = "used to";\n// @ts-expect-error previously typed\nlet b: number = "";\n')).toEqual([]);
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
