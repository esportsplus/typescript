import { describe, expect, it } from 'vitest';
import { build } from '~/audit/findings';

import type { Coverage, Executed, StaticCase } from '~/audit/types';


const ROOT = '/project';


function executed(line: number, duration: number, scripts: Coverage): Executed {
    return { duration, file: `${ROOT}/a.spec.ts`, id: `t${line}`, line, name: `test ${line}`, scripts, state: 'passed' };
}

function sleeping(file: string, line: number): StaticCase {
    return { file: `${ROOT}/${file}`, first: line, last: line, name: `test ${line}`, reasons: [{ code: 'sleep' }] };
}


describe('audit findings — ranking', () => {
    it('orders equal scores without coverage data by file, then line', () => {
        let report = build({
            cached: 0,
            cases: [sleeping('b.spec.ts', 3), sleeping('a.spec.ts', 9), sleeping('a.spec.ts', 2)],
            dynamic: false,
            elapsed: 0,
            executed: [],
            files: 2,
            root: ROOT
        });

        expect(report.findings.map((f) => `${f.file}:${f.line}`)).toEqual(['a.spec.ts:2', 'a.spec.ts:9', 'b.spec.ts:3']);
    });

    it('orders equal scores by least unique coverage, then by the slowest test', () => {
        let report = build({
            cached: 0,
            cases: [sleeping('a.spec.ts', 1), sleeping('a.spec.ts', 2), sleeping('a.spec.ts', 3)],
            dynamic: true,
            elapsed: 0,
            executed: [
                executed(1, 5, { s: [[0, 10, 1, 20, 30, 1]] }),
                executed(2, 1, { s: [[40, 50, 1]] }),
                executed(3, 9, { s: [[60, 70, 1]] })
            ],
            files: 1,
            root: ROOT
        });

        expect(report.findings.map((f) => [f.line, f.unique, f.duration])).toEqual([[3, 1, 9], [2, 1, 1], [1, 2, 5]]);
    });
});

describe('audit findings — matching', () => {
    it('reports a test no call site accounts for at the line vitest gave it', () => {
        let report = build({ cached: 0, cases: [], dynamic: true, elapsed: 0, executed: [executed(40, 2, {})], files: 1, root: ROOT });

        expect(report.findings).toEqual([{
            covered: 0,
            duration: 2,
            file: 'a.spec.ts',
            line: 40,
            name: 'test 40',
            reasons: [{ code: 'redundant', detail: '0 blocks, none unique' }, { code: 'set-cover-drop', detail: 'saves 2 ms' }],
            score: 45,
            unique: 0
        }]);
    });
});
