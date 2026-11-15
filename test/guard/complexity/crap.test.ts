import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { open } from './fixture';

import crap from '~/guard/crap/check';
import fs from 'node:fs';
import path from 'node:path';


// `wrapper` is cyclomatic 5 (four ifs); `nested` is its own function
let source = [
    'export function wrapper(a: number) {',
    '    if (a === 1) {',
    '        return function nested() {',
    '            return 0;',
    '        };',
    '    }',
    '    if (a === 2) {',
    '        return 2;',
    '    }',
    '    if (a === 3) {',
    '        return 3;',
    '    }',
    '    if (a === 4) {',
    '        return 4;',
    '    }',
    '    return 0;',
    '}',
    '',
].join('\n');

// [line, column] of each statement, as Istanbul numbers them (1-based lines, 0-based columns)
let NESTED: [number, number][] = [[4, 12]];

let WRAPPER: [number, number][] = [[2, 4], [3, 8], [7, 4], [8, 8], [10, 4], [11, 8], [13, 4], [14, 8], [16, 4]];

let project: ReturnType<typeof open>;


// An Istanbul coverage-final.json for src/a.ts with the given hit count per statement
function report(hits: { nested: number; wrapper: number }): string {
    let s: Record<string, number> = {},
        statementMap: Record<string, unknown> = {},
        statements = [...WRAPPER.map((at) => [at, hits.wrapper] as const), ...NESTED.map((at) => [at, hits.nested] as const)];

    for (let i = 0, n = statements.length; i < n; i++) {
        let [[line, column], count] = statements[i]!;

        s[i] = count;
        statementMap[i] = { end: { column: null, line }, start: { column, line } };
    }

    let file = path.join(project.dir, 'src', 'a.ts');

    return JSON.stringify({ [file]: { b: {}, branchMap: {}, f: {}, fnMap: {}, path: file, s, statementMap } });
}

function run(guard: Record<string, unknown>, coverage?: string, file = 'coverage/coverage-final.json') {
    if (coverage !== undefined) {
        project.write(file, coverage);
    }

    return project.analyze(guard);
}


beforeAll(() => {
    project = open({ 'a.ts': source });
});

beforeEach(() => {
    project.write('coverage/coverage-final.json', null);
});

afterAll(() => {
    project.close();
});


describe('crap — formula', () => {
    it('is complexity² × (1 − coverage)³ + complexity', () => {
        expect(crap.score(1, 1)).toBe(1);
        expect(crap.score(5, 0)).toBe(30);
        expect(crap.score(5, 1)).toBe(5);
        expect(crap.score(10, 0.5)).toBe(22.5);
        expect(crap.score(4, 0)).toBe(20);
    });
});

describe('crap — scoring against coverage', () => {
    it('reports an uncovered function above the default max of 24', () => {
        let diagnostics = run({ crap: {} }, report({ nested: 0, wrapper: 0 }));

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]!.channel).toBe('crap');
        expect(diagnostics[0]!.message).toMatch(/^function wrapper has a CRAP score of 30 \(cyclomatic complexity 5, 0% statement coverage\); the max is 24\. Test it or simplify it\.$/);
        expect(diagnostics[0]!.location.line).toBe(1);
        expect(diagnostics[0]!.severity).toBeUndefined();
    });

    it('passes a covered function', () => {
        let diagnostics = run({ crap: {} }, report({ nested: 1, wrapper: 1 }));

        expect(diagnostics).toEqual([]);
    });

    it('counts a nested function\'s statements toward it, not its parent', () => {
        let diagnostics = run({ crap: {} }, report({ nested: 1, wrapper: 0 }));

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]!.message).toMatch(/0% statement coverage/);
    });

    it('reads `max` and a `coverage` path relative to the tsconfig', () => {
        let coverage = report({ nested: 0, wrapper: 0 });

        expect(run({ crap: { coverage: 'reports/cov.json', max: 30 } }, coverage, 'reports/cov.json')).toEqual([]);
        expect(run({ crap: { coverage: 'reports/cov.json', max: 29 } }, coverage, 'reports/cov.json')).toHaveLength(1);
    });

    it('says only simplifying fixes a function whose complexity alone exceeds the max', () => {
        let diagnostics = run({ crap: { max: 4 } }, report({ nested: 1, wrapper: 1 }));

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]!.message).toMatch(/CRAP score of 5 .*the max is 4\. Even full coverage scores it 5, so only simplifying it or splitting it up can fix it\.$/);
    });

    it('skips a file edited after the report was written', () => {
        let coverage = report({ nested: 0, wrapper: 0 }),
            file = path.join(project.dir, 'src', 'a.ts'),
            { atime, mtime } = fs.statSync(file);

        project.write('coverage/coverage-final.json', coverage);
        fs.utimesSync(file, atime, new Date(Date.now() + 60_000));

        try {
            expect(run({ crap: {} })).toEqual([]);
        }
        finally {
            fs.utimesSync(file, atime, mtime);
        }
    });

    it('skips a file the report does not list', () => {
        let diagnostics = run({ crap: {} }, '{}');

        expect(diagnostics).toEqual([]);
    });
});

describe('crap — unusable coverage', () => {
    it('emits one not-checked finding naming the missing file', () => {
        let diagnostics = run({ crap: {} }),
            dir = project.dir;

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]!.channel).toBe('crap');
        expect(diagnostics[0]!.message).toContain(`CRAP was not checked: the coverage file ${path.join(dir, 'coverage', 'coverage-final.json')} is missing`);
        expect(diagnostics[0]!.location.fileName).toBe(path.join(dir, 'tsconfig.json'));
        expect(diagnostics[0]!.severity).toBe('warn');
    });

    it('emits one not-checked warning for a report that does not parse (read mid-write)', () => {
        let diagnostics = run({ crap: {} }, '{ not json');

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]!.message).toMatch(/CRAP was not checked: .* could not be read/);
        expect(diagnostics[0]!.severity).toBe('warn');
    });

    it('names a thrown non-Error value', () => {
        let read = fs.readFileSync;

        using _spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, options?: unknown) => {
            if (String(file).endsWith('coverage-final.json')) {
                throw 'locked';
            }

            return read(file, options as BufferEncoding);
        }) as typeof fs.readFileSync);

        let diagnostics = run({ crap: {} }, '{}');

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]!.message).toMatch(/CRAP was not checked: .* could not be read \(locked\)/);
    });

    it('emits one not-checked finding for a file that is not Istanbul coverage', () => {
        let diagnostics = run({ crap: {} }, '{ "a.ts": { "lines": {} } }');

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]!.message).toMatch(/a\.ts is not an Istanbul file coverage entry/);
        expect(diagnostics[0]!.severity).toBeUndefined();
    });
});
