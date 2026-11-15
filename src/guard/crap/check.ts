import fs from 'node:fs';
import measure from '../complexity/measure';
import path from 'node:path';

import type * as ts from '../adapter';
import type { AnalyzeConfig, Diagnostic } from '../kernel/types';
import type { Measure } from '../complexity/measure';


// The slice of an Istanbul `coverage-final.json` file entry this rule reads
// Why the report cannot be used; `transient` when a rerun is expected to fix it (no coverage run yet,
// or a report read while vitest is still writing it), which only warns
type Failure = {
    reason: string;
    transient: boolean;
};

type FileCoverage = {
    f: Record<string, number>;
    fnMap: Record<string, { loc: Range }>;
    path?: unknown;
    s: Record<string, number>;
    statementMap: Record<string, Range>;
};

type Options = {
    coverage?: string;
    max?: number;
};

type Position = {
    column: number;
    line: number;
};

type Range = {
    end: Position;
    start: Position;
};

type Tally = {
    called: boolean;
    covered: number;
    total: number;
};


const COVERAGE = 'coverage/coverage-final.json';

const MAX = 24;

const MISSING = 'is missing';


function before(a: Position, b: Position): boolean {
    return a.line < b.line || (a.line === b.line && a.column < b.column);
}


const check = (measures: ReadonlyArray<Measure>, config: AnalyzeConfig): Diagnostic[] => {
    let file = coveragePath(config),
        loaded = load(file),
        max = options(config).max ?? MAX;

    if (!(loaded instanceof Map)) {
        return [{
            channel: 'crap',
            location: { column: 1, end: 0, fileName: config.tsconfigPath, line: 1, pos: 0 },
            message: `CRAP was not checked: the coverage file ${file} ${loaded.reason}. Run the tests with coverage (vitest run --coverage) to write it.`,
            related: [],
            // A build without a (finished) coverage run still passes; a malformed report stays at the channel's level
            severity: loaded.transient ? 'warn' : undefined,
        }];
    }

    let diagnostics: Diagnostic[] = [],
        written = modified(file) ?? Infinity;

    for (let [sourceFile, functions] of group(measures)) {
        let entry = loaded.get(key(sourceFile.fileName));

        // A file the report does not list is outside the coverage scope (its `include`), not untested;
        // one edited since the report was written no longer matches its statement map
        if (!entry || (modified(sourceFile.fileName) ?? -Infinity) > written) {
            continue;
        }

        let tallies = tally(functions, entry);

        for (let i = 0, n = functions.length; i < n; i++) {
            let { cyclomatic, name, node } = functions[i]!,
                { called, covered, total } = tallies[i]!,
                coverage = total === 0 ? (called ? 1 : 0) : covered / total,
                crap = score(cyclomatic, coverage);

            if (crap <= max) {
                continue;
            }

            // At full coverage CRAP is the cyclomatic complexity, so above `max` no test can pass it
            diagnostics.push({
                channel: 'crap',
                location: measure.anchorOf(node, sourceFile),
                message: `function ${name} has a CRAP score of ${Math.round(crap * 10) / 10} (cyclomatic complexity ${cyclomatic}, ${Math.round(coverage * 100)}% statement coverage); the max is ${max}. ${cyclomatic > max ? `Even full coverage scores it ${cyclomatic}, so only simplifying it or splitting it up can fix it.` : 'Test it or simplify it.'}`,
                related: [],
            });
        }
    }

    return diagnostics;
};


function contains(start: Position, end: Position, position: Position): boolean {
    return !before(position, start) && before(position, end);
}


// The coverage file this config reads, resolved against the tsconfig; undefined when `crap` is off
const coverageFile = (config: AnalyzeConfig): string | undefined => {
    return (config.channels['crap']?.severity ?? 'off') === 'off' ? undefined : coveragePath(config);
};


function coveragePath(config: AnalyzeConfig): string {
    return path.resolve(path.dirname(config.tsconfigPath), options(config).coverage ?? COVERAGE);
}

function group(measures: ReadonlyArray<Measure>): Map<ts.SourceFile, Measure[]> {
    let groups = new Map<ts.SourceFile, Measure[]>();

    for (let i = 0, n = measures.length; i < n; i++) {
        let entry = measures[i]!,
            list = groups.get(entry.sourceFile);

        if (!list) {
            list = [];
            groups.set(entry.sourceFile, list);
        }

        list.push(entry);
    }

    return groups;
}

// Index of the innermost function whose range holds `position`; nested ranges start later
function innermost(spans: ReadonlyArray<Range>, position: Position): number {
    let found = -1;

    for (let i = 0, n = spans.length; i < n; i++) {
        let span = spans[i]!;

        if (contains(span.start, span.end, position) && (found === -1 || before(spans[found]!.start, span.start))) {
            found = i;
        }
    }

    return found;
}

// The maps `tally` reads are objects; their values are trusted as Istanbul writes them
function isFileCoverage(entry: unknown): entry is FileCoverage {
    return isObject(entry) && isObject(entry['s']) && isObject(entry['statementMap']) && isObject(entry['f']) && isObject(entry['fnMap']);
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Istanbul keys files by OS path; tsgo reports forward slashes
function key(fileName: string): string {
    let resolved = path.resolve(fileName).replace(/\\/g, '/');

    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

// The report by normalized file path, or why it cannot be used
function load(file: string): Map<string, FileCoverage> | Failure {
    let parsed: unknown;

    try {
        parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    }
    catch (error) {
        let failure = error instanceof Error ? error : new Error(String(error)),
            code = 'code' in failure && typeof failure.code === 'string' ? failure.code : undefined;

        return code === 'ENOENT'
            ? { reason: MISSING, transient: true }
            : { reason: `could not be read (${code ?? failure.message})`, transient: failure instanceof SyntaxError };
    }

    if (!isObject(parsed)) {
        return { reason: 'could not be read (not an Istanbul coverage map)', transient: false };
    }

    let coverage = new Map<string, FileCoverage>();

    for (let [name, entry] of Object.entries(parsed)) {
        if (!isFileCoverage(entry)) {
            return { reason: `could not be read (${name} is not an Istanbul file coverage entry)`, transient: false };
        }

        coverage.set(key(typeof entry.path === 'string' ? entry.path : name), entry);
    }

    return coverage;
}

// A file's last write time, undefined when it cannot be stat'd
function modified(file: string): number | undefined {
    try {
        return fs.statSync(file).mtimeMs;
    }
    catch {
        return undefined;
    }
}

function options(config: AnalyzeConfig): Options {
    return (config.channels['crap']?.options ?? {}) as Options;
}


// C.R.A.P. (Savoia & Evans): comp² × (1 − cov)³ + comp, cov in [0, 1]
const score = (complexity: number, coverage: number): number => {
    return complexity * complexity * (1 - coverage) ** 3 + complexity;
};


function spanOf(node: ts.Node, sf: ts.SourceFile): Range {
    let end = sf.getLineAndCharacterOfPosition(node.getEnd()),
        start = sf.getLineAndCharacterOfPosition(node.getStart(sf));

    return {
        end: { column: end.character, line: end.line + 1 },
        start: { column: start.character, line: start.line + 1 },
    };
}

// Each statement counts toward the innermost function holding its start, so a nested function's
// statements are its own; `fnMap` hits cover a function with no statements of its own
function tally(functions: ReadonlyArray<Measure>, entry: FileCoverage): Tally[] {
    let spans = functions.map((fn) => spanOf(fn.node, fn.sourceFile)),
        tallies = functions.map((): Tally => ({ called: false, covered: 0, total: 0 }));

    for (let id of Object.keys(entry.statementMap)) {
        let index = innermost(spans, entry.statementMap[id]!.start);

        if (index === -1) {
            continue;
        }

        tallies[index]!.total++;

        if ((entry.s[id] ?? 0) > 0) {
            tallies[index]!.covered++;
        }
    }

    for (let id of Object.keys(entry.fnMap)) {
        let index = innermost(spans, entry.fnMap[id]!.loc.start);

        if (index !== -1 && (entry.f[id] ?? 0) > 0) {
            tallies[index]!.called = true;
        }
    }

    return tallies;
}


export default { check, coverageFile, score };
