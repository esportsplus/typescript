import { describe, expect, it } from 'vitest';
import { contributions } from '~/audit/coverage';


describe('audit coverage — unique contribution', () => {
    it('gives two tests covering the same function no unique coverage and drops the slower one', () => {
        let { contributions: result } = contributions([
            { duration: 5, id: 'slow', scripts: { 'file:///p/a.ts': [[0, 100, 1]] } },
            { duration: 1, id: 'fast', scripts: { 'file:///p/a.ts': [[0, 100, 1]] } }
        ]);

        expect(result.get('slow')).toEqual({ covered: 1, dropped: true, unique: 0 });
        expect(result.get('fast')).toEqual({ covered: 1, dropped: false, unique: 0 });
    });

    it('credits a branch that one test folds into its function and another reports as skipped', () => {
        let { contributions: result, units } = contributions([
            { duration: 1, id: 'skips', scripts: { 'file:///p/a.ts': [[0, 100, 1, 10, 20, 0]] } },
            { duration: 1, id: 'takes', scripts: { 'file:///p/a.ts': [[0, 100, 1]] } }
        ]);

        expect(units).toBe(2);
        expect(result.get('takes')).toEqual({ covered: 2, dropped: false, unique: 1 });
        expect(result.get('skips')).toEqual({ covered: 1, dropped: true, unique: 0 });
    });

    it('does not count an uncalled closure as covered by the function around it', () => {
        let { contributions: result } = contributions([
            { duration: 1, id: 'defines', scripts: { 'file:///p/a.ts': [[0, 100, 1, 40, 60, 0]] } },
            { duration: 1, id: 'calls', scripts: { 'file:///p/a.ts': [[0, 100, 1, 40, 60, 2]] } }
        ]);

        expect(result.get('calls')!.unique).toBe(1);
        expect(result.get('defines')!.unique).toBe(0);
    });

    it('unions the processes of one test, each read against its own ranges', () => {
        let { contributions: result } = contributions([
            { duration: 1, id: 'both', scripts: { 'child:file:///p/c.mjs': [[0, 50, 1, 10, 20, 0], [0, 50, 1]] } },
            { duration: 1, id: 'one', scripts: { 'child:file:///p/c.mjs': [[0, 50, 1, 10, 20, 0]] } }
        ]);

        expect(result.get('both')).toEqual({ covered: 2, dropped: false, unique: 1 });
        expect(result.get('one')!.dropped).toBe(true);
    });
});

describe('audit coverage — set cover', () => {
    it('keeps two cheap tests over one slow test that covers the same units', () => {
        let { contributions: result } = contributions([
            { duration: 100, id: 'broad', scripts: { 'file:///p/a.ts': [[0, 10, 1, 20, 30, 1]] } },
            { duration: 1, id: 'left', scripts: { 'file:///p/a.ts': [[0, 10, 1]] } },
            { duration: 1, id: 'right', scripts: { 'file:///p/a.ts': [[20, 30, 1]] } }
        ]);

        expect([...result].filter(([, c]) => c.dropped).map(([id]) => id)).toEqual(['broad']);
    });

    it('drops a test that ran no project code at all', () => {
        let { contributions: result } = contributions([{ duration: 3, id: 'empty', scripts: {} }]);

        expect(result.get('empty')).toEqual({ covered: 0, dropped: true, unique: 0 });
    });
});
