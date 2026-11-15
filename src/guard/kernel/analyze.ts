import * as ts from '../adapter';

import { channelFor } from '../channels';
import { buildCallGraph } from './graph';
import { buildProgram } from './program';
import { createThrowIndex, disposeThrowIndex, resetThrowRun, scannedFiles } from '../exceptions/derive';
import { runChannel } from './fixpoint';
import { loadOverlays } from '../overlay/load';
import checkers from '../checker';
import comments from '../comments/check';
import complexity from '../complexity/check';
import crap from '../crap/check';
import deadcode from '../deadcode/check';
import duplicates from '../duplicates/check';
import loc from '../loc/check';
import measure from '../complexity/measure';
import packages from '../package/check';
import styles from '../styles/check';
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

// A rule that reads the program's files directly instead of flowing through the call graph;
// it runs when any of its channels is enabled.
type FileRule = {
    readonly channels: ReadonlyArray<string>;
    readonly label: string;
    run(program: ts.Program, config: AnalyzeConfig, enabled: ReadonlySet<string>): FileRuleResult;
};

type FileRuleResult = {
    // Appended to the rule's timing line.
    readonly detail?: string;
    readonly diagnostics: ReadonlyArray<Diagnostic>;
    readonly inputs?: ReadonlyArray<string>;
};


const FILE_RULES: ReadonlyArray<FileRule> = [
    {
        channels: ['loc'],
        label: 'loc',
        run: (program, config) => loc.check(program, config.channels['loc']!.options, config.projectRoot),
    },
    {
        channels: ['comments'],
        label: 'comments',
        run: (program, config) => ({ diagnostics: comments.check(program, config.channels['comments']!.options) }),
    },
    {
        channels: ['complexity', 'crap'],
        label: 'complexity',
        run: measured,
    },
    {
        channels: ['duplicates'],
        label: 'duplicates',
        run: (program, config) => ({ diagnostics: duplicates.check(program, config.channels['duplicates']!.options) }),
    },
    {
        channels: ['deadcode'],
        label: 'deadcode',
        run: (program, config) => deadcode.check(program, config.channels['deadcode']!.options, config.projectRoot),
    },
    {
        channels: ['package'],
        label: 'package',
        run: (_, config) => packages.check(config.projectRoot, config.channels['package']!.options),
    },
    {
        channels: ['styles'],
        label: 'styles',
        run: (program, config) => styles.check(program, config.channels['styles']!.options),
    },
];


// Analyze an already-built Program — the path the language-service plugin takes,
// reusing the editor's incrementally-updated program instead of building one.
// `throwIndex` (the cross-module `.js` scan cache) is owned by a long-lived caller
// (AnalyzeWorkspace in the LSP) so it survives across saves; when absent, a
// short-lived one is created and disposed per call (the CLI path). Every checker
// query is an IPC round-trip to tsgo and the graph and channels re-ask the same
// questions, so they share one memoized checker per program.
const analyzeProgram = (
    program: ts.Program,
    checker: ts.TypeChecker,
    config: AnalyzeConfig,
    throwIndex?: ThrowIndex,
): AnalyzeResult => {
    let index = throwIndex ?? createThrowIndex();
    resetThrowRun(index);
    try {
        return runAnalysis(program, checkers.cached(checker, program), config, index);
    }
    finally {
        if (!throwIndex) {
            disposeThrowIndex(index);
        }
    }
};


// complexity and crap score the same functions, so one measuring pass serves both
function measured(program: ts.Program, config: AnalyzeConfig, enabled: ReadonlySet<string>): FileRuleResult {
    let diagnostics: Diagnostic[] = [],
        functions = measure.measure(program);

    if (enabled.has('complexity')) {
        diagnostics.push(...complexity.check(functions, config.channels['complexity']!.options));
    }

    if (enabled.has('crap')) {
        diagnostics.push(...crap.check(functions, config));
    }

    return { detail: `${functions.length} functions`, diagnostics };
}

function runAnalysis(
    program: ts.Program,
    checker: ts.TypeChecker,
    config: AnalyzeConfig,
    throwIndex: ThrowIndex,
): AnalyzeResult {
    // Round-trips to tsgo since `start`, the cost the timings make visible.
    let roundTrips = (start: number): string =>
        `(${checkers.sent(checker) - start} checker round-trips)`;
    let started = checkers.sent(checker);
    let total = timing('analyze');
    let built = new Map<string, [ChannelConfig, Channel<unknown>]>();
    let instance = (name: string): [ChannelConfig, Channel<unknown>] | undefined => {
        let cached = built.get(name);
        if (cached) {
            return cached;
        }

        let channelConfig = config.channels[name],
            channel = channelConfig
                ? channelFor(name, throwIndex)
                : undefined;
        if (!channelConfig || !channel) {
            return undefined;
        }

        let entry: [ChannelConfig, Channel<unknown>] = [channelConfig, channel];
        built.set(name, entry);
        return entry;
    };

    // Enabled = every channel not turned `off`. Its diagnostics are reported.
    let enabled = new Set<string>();
    for (let [name, channelConfig] of Object.entries(config.channels)) {
        if (channelConfig.severity !== 'off') {
            enabled.add(name);
        }
    }

    // Runnable = enabled channels plus any channel they transitively `dependsOn`,
    // even when that dependency is `off` (a silent peer: it runs so its summaries
    // exist, but its diagnostics are discarded).
    let runnable = new Set<string>(),
        include = (name: string, stack: ReadonlySet<string>): void => {
            if (runnable.has(name) || stack.has(name)) {
                return;
            }

            let inst = instance(name);
            if (!inst) {
                return;
            }

            let next = new Set(stack).add(name);
            for (let dep of inst[1].dependsOn ?? []) {
                include(dep, next);
            }

            runnable.add(name);
        };

    for (let name of enabled) {
        include(name, new Set());
    }

    let { diagnostics, inputs } = runFileRules(program, config, enabled);

    if (runnable.size === 0) {
        total(`${program.getSourceFileNames().length} files ${roundTrips(started)}`);
        return { diagnostics, inputs };
    }

    let overlays = loadOverlays(),
        graphed = timing('analyze: call graph'),
        graph = buildCallGraph(program, checker, overlays);
    graphed(roundTrips(started));
    let analysis: Analysis = { checker, graph },
        peers = new Map<string, SummaryStore<unknown>>();
    for (let name of runnable) {
        let [channelConfig, channel] = instance(name)!,
            ran = timing(`analyze: ${name}`),
            before = checkers.sent(checker),
            result = runChannel(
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

    return { diagnostics, inputs: [...new Set([...inputs, ...scannedFiles(throwIndex)])].sort() };
}

function runFileRules(program: ts.Program, config: AnalyzeConfig, enabled: ReadonlySet<string>): { diagnostics: Diagnostic[]; inputs: ReadonlyArray<string> } {
    let diagnostics: Diagnostic[] = [],
        inputs = new Set<string>();

    for (let i = 0, n = FILE_RULES.length; i < n; i++) {
        let rule = FILE_RULES[i]!;

        if (!rule.channels.some((name) => enabled.has(name))) {
            continue;
        }

        let timed = timing(`analyze: ${rule.label}`),
            result = rule.run(program, config, enabled);

        diagnostics.push(...result.diagnostics);

        for (let input of result.inputs ?? []) {
            inputs.add(input);
        }

        timed(result.detail);
    }

    return { diagnostics, inputs: [...inputs].sort() };
}


// Build a Program from the config's tsconfig, then analyze it — the CLI path.
const analyze = (config: AnalyzeConfig): AnalyzeResult => {
    let built = buildProgram(config.tsconfigPath);
    try {
        return analyzeProgram(built.program, built.checker, config);
    }
    finally {
        built.dispose();
    }
};


export { analyze, analyzeProgram, type AnalyzeResult };
