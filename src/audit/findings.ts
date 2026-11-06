import { contributions } from './coverage';

import path from 'path';

import type { Contribution } from './coverage';
import type { Executed, Finding, Reason, ReasonCode, Report, StaticCase } from './types';


type Input = {
    cached: number;
    cases: StaticCase[];
    dynamic: boolean;
    elapsed: number;
    executed: Executed[];
    files: number;
    root: string;
};

type Totals = {
    dropped: number;
    failed: number;
    redundant: number;
    runtime: number;
    saved: number;
    skipped: number;
};


const MAX_SCORE = 100;

// How strongly each reason argues for removal or rewrite; a test's score sums its reasons, capped at MAX_SCORE
const WEIGHTS: Record<ReasonCode, number> = {
    'duplicate': 30,
    'exact-output': 20,
    'existence-only': 30,
    'no-assertions': 50,
    'owned-mock': 15,
    'redundant': 25,
    'set-cover-drop': 20,
    'skipped': 25,
    'sleep': 15,
    'source-text': 40,
    'todo': 10
};


function dynamicReasons(contribution: Contribution | undefined, duration: number): Reason[] {
    if (!contribution || contribution.unique > 0) {
        return [];
    }

    let reasons: Reason[] = [{ code: 'redundant', detail: `${contribution.covered} blocks, none unique` }];

    if (contribution.dropped) {
        reasons.push({ code: 'set-cover-drop', detail: `saves ${Math.round(duration)} ms` });
    }

    return reasons;
}

function finding(file: string, line: number, name: string, reasons: Reason[], root: string): Finding {
    let score = 0;

    for (let i = 0, n = reasons.length; i < n; i++) {
        score += WEIGHTS[reasons[i]!.code];
    }

    return {
        covered: null,
        duration: null,
        file: path.relative(root, file).replaceAll('\\', '/'),
        line,
        name,
        reasons,
        score: Math.min(score, MAX_SCORE),
        unique: null
    };
}

// The call site an executed test came from: vitest locates a test at its `it(` call, and a `.each`
// table can push that onto a later line, up to the line its body starts on
function locate(cases: ReadonlyArray<StaticCase> | undefined, line: number): StaticCase | undefined {
    return cases?.find((entry) => entry.first <= line && line <= entry.last);
}

function rank(a: Finding, b: Finding): number {
    return (b.score - a.score)
        || ((a.unique ?? Infinity) - (b.unique ?? Infinity))
        || ((b.duration ?? 0) - (a.duration ?? 0))
        || a.file.localeCompare(b.file)
        || (a.line - b.line);
}

function tally(totals: Totals, test: Executed, contribution: Contribution | undefined): void {
    totals.failed += test.state === 'failed' ? 1 : 0;
    totals.skipped += test.state === 'skipped' || test.state === 'pending' ? 1 : 0;

    if (!contribution) {
        return;
    }

    totals.runtime += test.duration;
    totals.redundant += contribution.unique === 0 ? 1 : 0;

    if (contribution.dropped) {
        totals.dropped++;
        totals.saved += test.duration;
    }
}


// Every flagged test, worst first, with the suite's redundancy summary
const build = (input: Input): Report => {
    let byFile = Map.groupBy(input.cases, (entry) => entry.file),
        findings: Finding[] = [],
        matched = new Set<StaticCase>(),
        passed = input.executed.filter((test) => test.state === 'passed'),
        { contributions: measured, units } = contributions(passed),
        totals: Totals = { dropped: 0, failed: 0, redundant: 0, runtime: 0, saved: 0, skipped: 0 };

    for (let i = 0, n = input.executed.length; i < n; i++) {
        let test = input.executed[i]!,
            contribution = measured.get(test.id),
            found = locate(byFile.get(test.file), test.line);

        if (found) {
            matched.add(found);
        }

        tally(totals, test, contribution);

        let reasons = [...(found?.reasons ?? []), ...dynamicReasons(contribution, test.duration)];

        if (reasons.length > 0) {
            findings.push({
                ...finding(test.file, found?.first ?? test.line, test.name, reasons, input.root),
                covered: contribution?.covered ?? null,
                duration: test.duration,
                unique: contribution?.unique ?? null
            });
        }
    }

    for (let i = 0, n = input.cases.length; i < n; i++) {
        let entry = input.cases[i]!;

        if (!matched.has(entry) && entry.reasons.length > 0) {
            findings.push(finding(entry.file, entry.first, entry.name, entry.reasons, input.root));
        }
    }

    return {
        findings: findings.sort(rank),
        summary: {
            ...totals,
            cached: input.cached,
            dynamic: input.dynamic,
            elapsed: input.elapsed,
            files: input.files,
            flagged: findings.length,
            tests: input.dynamic ? input.executed.length : input.cases.length,
            units
        }
    };
};


export { build };
