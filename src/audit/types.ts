// Script id → per process that ran it, flat `[start, end, count, …]` V8 block ranges into the executed code
type Coverage = Record<string, number[][]>;

type Executed = {
    duration: number;
    file: string;
    id: string;
    line: number;
    name: string;
    scripts: Coverage;
    state: string;
};

type Finding = {
    covered: number | null;
    duration: number | null;
    file: string;
    line: number;
    name: string;
    reasons: Reason[];
    score: number;
    unique: number | null;
};

type Reason = {
    code: ReasonCode;
    detail?: string;
};

type ReasonCode =
    'duplicate' | 'exact-output' | 'existence-only' | 'no-assertions' | 'owned-mock' | 'redundant' |
    'set-cover-drop' | 'skipped' | 'sleep' | 'source-text' | 'todo';

type Report = {
    findings: Finding[];
    summary: Summary;
};

// One `it`/`test` call site; a call inside a loop or `.each` yields several executed tests
type StaticCase = {
    file: string;
    first: number;
    last: number;
    name: string;
    reasons: Reason[];
};

type Summary = {
    cached: number;
    dropped: number;
    dynamic: boolean;
    elapsed: number;
    failed: number;
    files: number;
    flagged: number;
    redundant: number;
    runtime: number;
    saved: number;
    skipped: number;
    tests: number;
    units: number;
};


export type { Coverage, Executed, Finding, Reason, ReasonCode, Report, StaticCase, Summary };
