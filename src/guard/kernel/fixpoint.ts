import type {
    Analysis,
    Channel,
    DiagnoseContext,
    Diagnostic,
    FunctionInfo,
    Summary,
    SummaryStore,
    TransferContext,
} from './types';


// After this many rounds an SCC folds new values toward top via `widen`.
const WIDEN_AFTER = 3;

// Hard backstop so a misbehaving channel can never spin forever.
const MAX_ROUNDS = 12;


function setsEqual(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
    if (a.size !== b.size) {
        return false;
    }

    for (let x of a) {
        if (!b.has(x)) {
            return false;
        }
    }

    return true;
}

// Iterative Tarjan SCC. Emits components in reverse-topological order (a node's
// successors/callees come out before the node itself), so processing the returned
// list in order lets a caller's transfer read already-converged callee summaries.
// Iterative (not recursive) so a deep real-world call chain cannot blow the stack.
function tarjanSccs(
    nodes: ReadonlyArray<FunctionInfo>,
    successors: (fn: FunctionInfo) => ReadonlyArray<FunctionInfo>,
): FunctionInfo[][] {
    let index = new Map<string, number>(),
        low = new Map<string, number>(),
        onStack = new Set<string>(),
        stack: FunctionInfo[] = [],
        sccs: FunctionInfo[][] = [],
        counter = 0;

    type Frame  = {
        readonly node: FunctionInfo;
        readonly succ: ReadonlyArray<FunctionInfo>;
        i: number;
    };

    let open = (node: FunctionInfo): Frame => {
        index.set(node.id, counter);
        low.set(node.id, counter);
        counter += 1;
        stack.push(node);
        onStack.add(node.id);
        return { i: 0, node, succ: successors(node) };
    };

    for (let start of nodes) {
        if (index.has(start.id)) {
            continue;
        }

        let work: Frame[] = [open(start)];
        while (work.length > 0) {
            let frame = work[work.length - 1]!,
                node = frame.node;
            if (frame.i < frame.succ.length) {
                let w = frame.succ[frame.i]!;
                frame.i += 1;
                if (!index.has(w.id)) {
                    work.push(open(w));
                }
                else if (onStack.has(w.id)) {
                    // Back/cross edge into the current stack: pull the low-link down.
                    low.set(
                        node.id,
                        Math.min(low.get(node.id)!, index.get(w.id)!),
                    );
                }

                continue;
            }

            // All successors visited: if `node` roots an SCC, pop it off the stack.
            if (low.get(node.id) === index.get(node.id)) {
                let component: FunctionInfo[] = [];
                for (;;) {
                    let w = stack.pop()!;
                    onStack.delete(w.id);
                    component.push(w);
                    if (w.id === node.id) {
                        break;
                    }
                }

                sccs.push(component);
            }

            work.pop();
            let parent = work[work.length - 1];
            if (parent) {
                low.set(
                    parent.node.id,
                    Math.min(low.get(parent.node.id)!, low.get(node.id)!),
                );
            }
        }
    }

    return sccs;
}


const runChannel = <V>(
    analysis: Analysis,
    channel: Channel<V>,
    channelConfig: unknown,
    peers: ReadonlyMap<string, SummaryStore<unknown>>,
): { store: SummaryStore<V>; diagnostics: Diagnostic[] } => {
    let graph = analysis.graph,
        reached = graph.reachedFunctions(),
        calleesOf = graph.calleesOf,
        summaries = new Map<string, Summary<V>>(),
        bottomSummary = (): Summary<V> => ({
            fromCallbacks: new Set<number>(),
            value: channel.bottom(),
        }),
        summaryOf = (fn: FunctionInfo): Summary<V> =>
            summaries.get(fn.id) ?? bottomSummary(),
        makeTransferContext = (fn: FunctionInfo): TransferContext<V> => ({
            checker: analysis.checker,
            fn,
            peerSummaryValue: (peerChannel, fnId) =>
                peers.get(peerChannel)?.get(fnId).value,
            resolveCall: (call) => graph.resolveCall(call, channel.name),
            resolveCallFor: (peerChannel, call) =>
                graph.resolveCall(call, peerChannel),
            summaryOf,
        });

    channel.prepare?.({
        checker: analysis.checker,
        fns: reached,
        resolveCall: (call) => graph.resolveCall(call, channel.name),
    });

    // Reverse-topological order: callees and callback arguments before the functions reading them.
    let sccs = tarjanSccs(reached, graph.dependenciesOf);

    for (let scc of sccs) {
        for (let fn of scc) {
            summaries.set(fn.id, bottomSummary());
        }

        if (
            scc.length === 1 &&
            !graph.dependenciesOf(scc[0]!).some((dep) => dep.id === scc[0]!.id)
        ) {
            let fn = scc[0]!;

            summaries.set(fn.id, channel.transfer(makeTransferContext(fn)));
            continue;
        }

        let round = 0;
        for (;;) {
            round += 1;
            let changed = false;
            for (let fn of scc) {
                let prev = summaries.get(fn.id)!;
                let computed = channel.transfer(makeTransferContext(fn));
                // Widening trigger: after WIDEN_AFTER rounds the SCC has not settled, so
                // fold the growing value toward top to guarantee termination.
                let nextValue =
                    round > WIDEN_AFTER
                        ? channel.widen(prev.value, computed.value, round)
                        : computed.value;
                let next: Summary<V> = {
                    fromCallbacks: computed.fromCallbacks,
                    value: nextValue,
                };
                summaries.set(fn.id, next);
                if (
                    !channel.equals(prev.value, next.value) ||
                    !setsEqual(prev.fromCallbacks, next.fromCallbacks)
                ) {
                    changed = true;
                }
            }

            if (!changed) {
                break;
            }

            if (round >= MAX_ROUNDS) {
                // Backstop hit: accept the current (widened) values rather than loop.
                break;
            }
        }
    }

    // Reverse call-graph edges (callee id -> callers).
    let reverse = new Map<string, FunctionInfo[]>();
    for (let fn of reached) {
        for (let callee of calleesOf(fn)) {
            let callers = reverse.get(callee.id);
            if (callers) {
                callers.push(fn);
            }
            else {
                reverse.set(callee.id, [fn]);
            }
        }
    }

    // Call-graph roots: reached functions no reached function calls. Computed once.
    let roots = reached.filter(
        (fn) => (reverse.get(fn.id) ?? []).length === 0,
    ),
        diagnostics: Diagnostic[] = [],
        seen = new Set<string>();
    for (let fn of reached) {
        let ctx: DiagnoseContext<V> = {
            channelConfig,
            checker: analysis.checker,
            fn,
            peerSummaryValue: (peerChannel, fnId) =>
                peers.get(peerChannel)?.get(fnId).value,
            resolveCall: (call) => graph.resolveCall(call, channel.name),
            resolveCallFor: (peerChannel, call) =>
                graph.resolveCall(call, peerChannel),
            roots: () => roots,
            summaryOf,
        };
        for (let d of channel.diagnose(ctx)) {
            let key = `${d.channel}\u0000${d.location.fileName}\u0000${d.location.pos}\u0000${d.message}`;
            if (seen.has(key)) {
                continue;
            }

            seen.add(key);
            diagnostics.push(d);
        }
    }

    let store: SummaryStore<V> = {
        get: (id) => summaries.get(id) ?? bottomSummary(),
    };
    return { diagnostics, store };
};


export { runChannel };
