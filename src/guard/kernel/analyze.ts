import * as ts from '../adapter';

import { channelFor } from '../channels';
import { buildCallGraph } from './graph';
import { buildProgram } from './program';
import { createThrowIndex, disposeThrowIndex } from '../exceptions/derive';
import { runChannel } from './fixpoint';
import { loadOverlays } from '../overlay/load';
import checkers from '../checker';
import comments from '../comments/check';
import complexity from '../complexity/check';
import crap from '../crap/check';
import duplicates from '../duplicates/check';
import loc from '../loc/check';
import measure from '../complexity/measure';
import timing from '../../timing';

import type {
    Analysis,
    AnalyzeConfig,
    Channel,
    ChannelConfig,
    Diagnostic,
    SummaryStore,
} from './types';
import type { ThrowIndex } from '../exceptions/derive';

type AnalyzeResult  = {
    readonly diagnostics: ReadonlyArray<Diagnostic>;
    // Files read from disk outside the program (the assets `loc` discovers and every path it probed).
    readonly inputs: ReadonlyArray<string>;
};

// Analyze an already-built Program — the path the language-service plugin takes,
// reusing the editor's incrementally-updated program instead of building one.
// `throwIndex` (the cross-module `.js` scan cache) is owned by a long-lived caller
// (AnalyzeWorkspace in the LSP) so it survives across saves; when absent, a
// short-lived one is created and disposed per call (the CLI path). Every checker
// query is an IPC round-trip to tsgo and the graph and channels re-ask the same
// questions, so they share one memoized checker per program.
function analyzeProgram(
    program: ts.Program,
    checker: ts.TypeChecker,
    config: AnalyzeConfig,
    throwIndex?: ThrowIndex,
): AnalyzeResult {
    const index = throwIndex ?? createThrowIndex();
    try {
        return runAnalysis(program, checkers.cached(checker, program), config, index);
    } finally {
        if (!throwIndex) {
            disposeThrowIndex(index);
        }
    }
}

function runAnalysis(
    program: ts.Program,
    checker: ts.TypeChecker,
    config: AnalyzeConfig,
    throwIndex: ThrowIndex,
): AnalyzeResult {
    // Round-trips to tsgo since `start`, the cost the timings make visible.
    const roundTrips = (start: number): string =>
        `(${checkers.sent(checker) - start} checker round-trips)`;
    const started = checkers.sent(checker);
    const total = timing('analyze');
    const built = new Map<string, [ChannelConfig, Channel<unknown>]>();
    const instance = (name: string): [ChannelConfig, Channel<unknown>] | undefined => {
        const cached = built.get(name);
        if (cached) {
            return cached;
        }
        const channelConfig = config.channels[name];
        const channel = channelConfig
            ? channelFor(name, throwIndex)
            : undefined;
        if (!channelConfig || !channel) {
            return undefined;
        }
        const entry: [ChannelConfig, Channel<unknown>] = [channelConfig, channel];
        built.set(name, entry);
        return entry;
    };

    // Enabled = every channel not turned `off`. Its diagnostics are reported.
    const enabled = new Set<string>();
    for (const [name, channelConfig] of Object.entries(config.channels)) {
        if (channelConfig.severity !== 'off') {
            enabled.add(name);
        }
    }

    // Runnable = enabled channels plus any channel they transitively `dependsOn`,
    // even when that dependency is `off` (a silent peer: it runs so its summaries
    // exist, but its diagnostics are discarded).
    const runnable = new Set<string>();
    const include = (name: string, stack: ReadonlySet<string>): void => {
        if (runnable.has(name) || stack.has(name)) {
            return;
        }
        const inst = instance(name);
        if (!inst) {
            return;
        }
        const next = new Set(stack).add(name);
        for (const dep of inst[1].dependsOn ?? []) {
            include(dep, next);
        }
        runnable.add(name);
    };
    for (const name of enabled) {
        include(name, new Set());
    }

    const diagnostics: Diagnostic[] = [];
    let inputs: ReadonlyArray<string> = [];
    if (enabled.has('loc')) {
        const counted = timing('analyze: loc');
        const checked = loc.check(program, config.channels['loc']!.options, config.projectRoot);
        diagnostics.push(...checked.diagnostics);
        inputs = checked.inputs;
        counted();
    }
    if (enabled.has('comments')) {
        const counted = timing('analyze: comments');
        diagnostics.push(...comments.check(program, config.channels['comments']!.options));
        counted();
    }

    if (enabled.has('complexity') || enabled.has('crap')) {
        let measured = timing('analyze: complexity'),
            functions = measure.measure(program);

        if (enabled.has('complexity')) {
            diagnostics.push(...complexity.check(functions, config.channels['complexity']!.options));
        }

        if (enabled.has('crap')) {
            diagnostics.push(...crap.check(functions, config));
        }

        measured(`${functions.length} functions`);
    }

    if (enabled.has('duplicates')) {
        const hashed = timing('analyze: duplicates');
        diagnostics.push(...duplicates.check(program, config.channels['duplicates']!.options));
        hashed();
    }

    if (runnable.size === 0) {
        total(`${program.getSourceFileNames().length} files ${roundTrips(started)}`);
        return { diagnostics, inputs };
    }

    const overlays = loadOverlays();
    const graphed = timing('analyze: call graph');
    const graph = buildCallGraph(program, checker, overlays);
    graphed(roundTrips(started));
    const analysis: Analysis = { checker, graph };
    const peers = new Map<string, SummaryStore<unknown>>();
    for (const name of runnable) {
        const [channelConfig, channel] = instance(name)!;
        const ran = timing(`analyze: ${name}`);
        const before = checkers.sent(checker);
        const result = runChannel(
            analysis,
            channel,
            channelConfig.options,
            peers,
        );
        ran(roundTrips(before));
        peers.set(name, result.store);
        // Silent peer: pulled in only as a dependency of an enabled channel; keep
        // its summaries for that channel, discard its own diagnostics.
        if (enabled.has(name)) {
            diagnostics.push(...result.diagnostics);
        }
    }

    total(`${program.getSourceFileNames().length} files ${roundTrips(started)}`);

    return { diagnostics, inputs };
}

// Build a Program from the config's tsconfig, then analyze it — the CLI path.
function analyze(config: AnalyzeConfig): AnalyzeResult {
    const built = buildProgram(config.tsconfigPath);
    try {
        return analyzeProgram(built.program, built.checker, config);
    } finally {
        built.dispose();
    }
}


export { analyze, analyzeProgram, type AnalyzeResult };
