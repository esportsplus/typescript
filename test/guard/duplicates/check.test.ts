import { describe, expect, it } from 'vitest';

import { analyzeFixture } from '../harness';
import { configFromObject } from '~/guard/kernel/config';

import duplicates from '~/guard/duplicates/check';


// Six statements: one past the `let`/`if` split keeps every copy at the default threshold.
function body(a: string, b: string, literal: string): string {
    return `{
    let ${a} = ${literal};
    let ${b} = [${a}];

    for (let i = 0; i < ${b}.length; i++) {
        if (${b}[i] === ${a}) {
            ${a} = ${b}[i] + 1;
        }
    }

    return ${a};
}`;
}

function run(sources: Record<string, string>, options: Record<string, unknown> = {}) {
    return analyzeFixture(sources, { channels: { duplicates: options } });
}


describe('duplicates — matching', () => {
    it('matches renamed copies with different literal values across files', () => {
        let diags = run({
            'a.ts': `export function first(x: number) ${body('total', 'items', '1')}\n`,
            'b.ts': `export const second = (y: number) => ${body('sum', 'values', '2')};\n`
        });

        expect(diags).toHaveLength(1);
        expect(diags[0]!.channel).toBe('duplicates');
        expect(diags[0]!.message).toMatch(/^function body of 6 statements is duplicated in 1 other place/);
        expect(diags[0]!.location.fileName).toMatch(/a\.ts$/);
        expect(diags[0]!.location.line).toBe(1);
        expect(diags[0]!.related).toHaveLength(1);
        expect(diags[0]!.related[0]!.location.fileName).toMatch(/b\.ts$/);
        expect(diags[0]!.related[0]!.message).toBe('duplicate function body');
    });

    it('reports one finding per group, at the first copy, with every other copy related', () => {
        let diags = run({
            'a.ts': `export function one() ${body('a', 'b', '0')}\nexport function two() ${body('c', 'd', '0')}\n`,
            'b.ts': `export class K { three() ${body('e', 'f', '0')} }\n`
        });

        expect(diags).toHaveLength(1);
        expect(diags[0]!.message).toMatch(/duplicated in 2 other places/);
        expect(diags[0]!.location.line).toBe(1);
        expect(diags[0]!.related.map((r) => [r.location.fileName.slice(-4), r.location.line])).toEqual([['a.ts', 13], ['b.ts', 1]]);
    });

    it('orders independent groups of one size by their first copy, skipping bodiless functions', () => {
        let other = body('a', 'b', '0').replace('return a;', 'throw a;'),
            diags = run({
                'a.ts': `export function one() ${other}\nexport function two() ${body('a', 'b', '0')}\n`,
                'b.ts': `export const arrow = (x: number) => x + 1;\nexport function three(): number;\nexport function three() ${body('a', 'b', '0')}\n`,
                'c.ts': `export function four() ${other}\n`,
                'd.ts': `export function five() ${other}\n`
            });

        expect(diags.map((d) => [d.location.fileName.slice(-4), d.location.line, d.related.map((r) => r.location.fileName.slice(-4))])).toEqual([
            ['a.ts', 1, ['c.ts', 'd.ts']],
            ['a.ts', 13, ['b.ts']]
        ]);
    });

    it('anchors at the first copy by file name, whatever order the program holds the files in', () => {
        let diags = run({
            'a.ts': `import { first } from './z';\n\nexport function second() ${body('c', 'd', '0')}\nfirst();\n`,
            'z.ts': `export function first() ${body('a', 'b', '0')}\n`
        });

        expect(diags).toHaveLength(1);
        expect(diags[0]!.location.fileName).toMatch(/a\.ts$/);
        expect(diags[0]!.related[0]!.location.fileName).toMatch(/z\.ts$/);
    });

    it('keeps the binding structure: a + a does not match a + b', () => {
        let same = body('a', 'b', '0'),
            crossed = same.replace('let b = [a];', 'let b = [b];');

        expect(run({ 'a.ts': `export function one() ${same}\nexport function two() ${crossed}\n` })).toEqual([]);
    });

    it('keeps unary operators: !x does not match -x', () => {
        let plus = body('a', 'b', '0').replace('return a;', 'return -a;'),
            not = body('a', 'b', '0').replace('return a;', 'return !a;');

        expect(run({ 'a.ts': `export function one() ${plus}\nexport function two() ${not}\n` })).toEqual([]);
    });

    it('keeps the literal kind: a number does not match a string', () => {
        expect(run({ 'a.ts': `export function one() ${body('a', 'b', '0')}\nexport function two() ${body('a', 'b', '"0"')}\n` })).toEqual([]);
    });

    it('ignores comments', () => {
        let commented = body('a', 'b', '0').replace('{', '{\n    // explained\n    /** doc */');

        expect(run({ 'a.ts': `export function one() ${body('a', 'b', '0')}\nexport function two() ${commented}\n` })).toHaveLength(1);
    });
});

describe('duplicates — blocks', () => {
    it('matches cloned blocks inside otherwise different functions', () => {
        let diags = run({
            'a.ts': `export function one(flag: boolean) {\n    if (flag) ${body('a', 'b', '0')}\n    return 1;\n}\n`,
            'b.ts': `export function two() {\n    console.log('x');\n    while (true) ${body('c', 'd', '1')}\n}\n`
        });

        expect(diags).toHaveLength(1);
        expect(diags[0]!.message).toMatch(/^block of 6 statements/);
        expect(diags[0]!.location.line).toBe(2);
        expect(diags[0]!.related[0]!.message).toBe('duplicate block');
    });

    it('does not restate blocks inside a reported function copy', () => {
        let nested = `{\n    let z = 0;\n    if (z) ${body('a', 'b', '0')}\n    return z;\n}`;

        let diags = run({ 'a.ts': `export function one() ${nested}\nexport function two() ${nested}\n` });

        expect(diags).toHaveLength(1);
        expect(diags[0]!.message).toMatch(/^function body of 9 statements/);
    });
});

describe('duplicates — threshold', () => {
    it('defaults to 6 statements', () => {
        let five = body('a', 'b', '0').replace('    let b = [a];\n', '    let b = [0];\n').replace('let a = 0;', ''),
            getter = 'export class A { get x() { return this.y; } y = 1; }\nexport class B { get x() { return this.y; } y = 1; }\n';

        expect(duplicates.DEFAULT_MIN).toBe(6);
        expect(run({ 'a.ts': `export function one() ${five}\nexport function two() ${five}\n` })).toEqual([]);
        expect(run({ 'a.ts': getter })).toEqual([]);
    });

    it('honors a configured min', () => {
        let getter = 'export class A { get x() { return this.y; } y = 1; }\nexport class B { get x() { return this.y; } y = 1; }\n';

        expect(run({ 'a.ts': getter }, { min: 1 })).toHaveLength(1);
        expect(run({ 'a.ts': `export function one() ${body('a', 'b', '0')}\nexport function two() ${body('c', 'd', '0')}\n` }, { min: 7 })).toEqual([]);
    });

    it('is off unless configured', () => {
        let sources = { 'a.ts': `export function one() ${body('a', 'b', '0')}\nexport function two() ${body('c', 'd', '0')}\n` };

        expect(analyzeFixture(sources, { channels: {} })).toEqual([]);
    });
});

describe('duplicates — config', () => {
    it('accepts min as a positive integer', () => {
        expect(configFromObject({ duplicates: { min: 8 } }, '/').channels['duplicates']!.options).toEqual({ min: 8 });
    });

    it('rejects a min that is not a positive integer', () => {
        expect(() => configFromObject({ duplicates: { min: 0 } }, '/')).toThrow(/duplicates\.min must be a positive integer/);
        expect(() => configFromObject({ duplicates: { min: 2.5 } }, '/')).toThrow(/duplicates\.min must be a positive integer/);
        expect(() => configFromObject({ duplicates: { min: '6' } }, '/')).toThrow(/duplicates\.min must be a positive integer/);
    });

    it('rejects unknown options', () => {
        expect(() => configFromObject({ duplicates: { tokens: 50 } }, '/')).toThrow(/duplicates\.tokens is not a supported option/);
    });
});
