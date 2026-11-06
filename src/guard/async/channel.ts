import * as ts from '../adapter';

import type {
    CalleeResolution,
    Channel,
    DiagnoseContext,
    Diagnostic,
    DiagnosticFix,
    FunctionInfo,
    FunctionLike,
    PrepareContext,
    Summary,
    TransferContext,
} from '../kernel/types';
import { bodyOf, hasModifier, isAwaited, unwrap } from '../kernel/ast';
import { isFunctionLike, locationOf } from '../kernel/ids';
import { calleeText, CHAIN_METHODS, optionFix } from './calls';
import { checkLoops } from './loop';
import { type Caches, isPromiseType, prefetchPromiseTypes, prefetchReturnTypes, returnsPromise } from './returns';
import { heldSignalNames, type HeldSignals } from './signal';
import { checkTimeout } from './timeout';
import { type AsyncValue, bottom, equals, promise, widen } from './value';


// The async aggregators whose input decides fan-out width, and whose result is a
// promise ownership moves into.
const AGGREGATORS = new Set(['all', 'allSettled', 'race', 'any']);

// Tuple element flags that make a tuple's length unbounded (Rest | Variadic).
const UNBOUNDED_TUPLE_FLAGS = 12;


// Per-diagnose working state shared by the ownership/fan-out walk.
type Env  = {
    readonly checker: ts.TypeChecker;
    readonly fn: FunctionLike;
    readonly summaryOf: (fn: FunctionInfo) => Summary<AsyncValue>;
    readonly resolveCall: (
        call: ts.CallExpression | ts.NewExpression,
    ) => CalleeResolution;
    readonly heldSignalNames: (fn: FunctionInfo) => HeldSignals;
    // Names bound to an AbortSignal the current function holds (A3).
    readonly held: HeldSignals;
    readonly promiseTypes: Map<number, boolean>;
};


// Promise typing

// Whether the nearest enclosing function is async — `await` is only a valid fix
// inside one.
function enclosingAsync(node: ts.Node): boolean {
    let p = node.parent;
    while (p) {
        if (isFunctionLike(p)) {
            return hasModifier(p, ts.SyntaxKind.AsyncKeyword);
        }

        p = p.parent;
    }

    return false;
}

// A call produces an owned-relevant promise. App targets answer from their
// converged summary (call-graph aware); overlay/lib/unresolved leaves fall back
// to the checker's type at the call site.
function producesPromise(
    env: Env,
    call: ts.CallExpression | ts.NewExpression,
): boolean {
    let res = env.resolveCall(call);
    if (res.targets.length > 0) {
        return res.targets.some((t) => env.summaryOf(t).value.returnsPromise);
    }

    return isPromiseType(
        env.checker,
        env.checker.getTypeAtLocation(call),
        env.promiseTypes,
    );
}
// Callee identity

// The aggregator member (all/allSettled/race/any) of a `Promise.<m>(…)` call.
function aggregatorOf(call: ts.CallExpression): string | undefined {
    let callee = call.expression;
    if (
        !ts.isPropertyAccessExpression(callee) ||
        !ts.isIdentifier(callee.expression)
    ) {
        return undefined;
    }

    if (
        callee.expression.text !== 'Promise' ||
        !AGGREGATORS.has(callee.name.text)
    ) {
        return undefined;
    }

    return callee.name.text;
}

// Ownership classification

// A call is a promise-chain continuation when its result feeds a `.then/.catch/
// .finally` call — ownership is decided at the chain top, so the inner call is
// skipped to avoid double-reporting.
function isChainContinuation(
    call: ts.CallExpression | ts.NewExpression,
): boolean {
    let parent = call.parent;
    if (
        !parent ||
        !ts.isPropertyAccessExpression(parent) ||
        parent.expression !== call
    ) {
        return false;
    }

    return (
        CHAIN_METHODS.has(parent.name.text) &&
        ts.isCallExpression(parent.parent) &&
        parent.parent.expression === parent
    );
}

// A promise chain that installs a rejection handler (`.catch(fn)` or a two-arg
// `.then(onFulfilled, onRejected)`) anywhere along its length: its rejections are
// observed, so a dropped chain top is not an unhandled-rejection orphan.
function chainHandlesRejection(
    call: ts.CallExpression | ts.NewExpression,
): boolean {
    let cur: ts.Expression = call;
    while (
        ts.isCallExpression(cur) &&
        ts.isPropertyAccessExpression(cur.expression)
    ) {
        let member = cur.expression.name.text;
        if (member === 'catch' && cur.arguments.length >= 1) {
            return true;
        }

        if (member === 'then' && cur.arguments.length >= 2) {
            return true;
        }

        cur = cur.expression.expression;
    }

    return false;
}

function isValueTransparent(node: ts.Node, child: ts.Node): boolean {
    if (ts.isParenthesizedExpression(node)) {
        return true;
    }

    if (ts.isConditionalExpression(node)) {
        return node.whenTrue === child || node.whenFalse === child;
    }

    if (ts.isBinaryExpression(node) && node.right === child) {
        let k = node.operatorToken.kind;
        return (
            k === ts.SyntaxKind.AmpersandAmpersandToken ||
            k === ts.SyntaxKind.BarBarToken ||
            k === ts.SyntaxKind.QuestionQuestionToken ||
            k === ts.SyntaxKind.CommaToken
        );
    }

    return false;
}

function isOrphan(node: ts.Node): boolean {
    let child = node,
        parent = node.parent;
    while (parent && isValueTransparent(parent, child)) {
        child = parent;
        parent = parent.parent;
    }

    return parent !== undefined && ts.isExpressionStatement(parent);
}
// Fan-out

// A statically-sized input — an array literal without spreads, or a fixed-length
// tuple type. Everything else is a dynamically-sized (unbounded) input.
function isBoundedInput(env: Env, arg: ts.Expression): boolean {
    let e = unwrap(arg);
    if (ts.isArrayLiteralExpression(e)) {
        return !e.elements.some((el) => ts.isSpreadElement(el));
    }

    let type = env.checker.getTypeAtLocation(e);
    if (type && type.isTupleType()) {
        let flags =
            (type as { elementFlags?: ReadonlyArray<number> }).elementFlags ??
            [];
        return !flags.some((f) => (f & UNBOUNDED_TUPLE_FLAGS) !== 0);
    }

    return false;
}
// Cancellation (A3)

function overlayCancellable(env: Env, call: ts.CallExpression): boolean {
    let entry = env.resolveCall(call).overlay?.entry as
        | { cancellable?: unknown }
        | undefined;
    return entry?.cancellable === true;
}

// A call whose callee wants an AbortSignal: an overlay-marked cancellable leaf,
// or an app function that itself declares an AbortSignal parameter. The latter is
// wrapper inheritance — a wrapper that accepts a signal to forward propagates the
// requirement to its own callers.
function callRequiresSignal(env: Env, call: ts.CallExpression): boolean {
    if (overlayCancellable(env, call)) {
        return true;
    }

    return env
        .resolveCall(call)
        .targets.some((t) => env.heldSignalNames(t).size > 0);
}

// Whether any argument subtree passes a held signal by name (positional
// `fn(signal)`, shorthand `{ signal }`, or `{ signal: signal }`).
function forwardsSignal(
    call: ts.CallExpression,
    held: HeldSignals,
): boolean {
    let found = false,
        visit = (n: ts.Node): void => {
            if (found) {
                return;
            }

            if (ts.isIdentifier(n) && held.has(n.text)) {
                found = true;
                return;
            }

            ts.forEachChild(n, visit);
        };

    for (let arg of call.arguments) {
        visit(arg);
    }

    return found;
}
// Diagnostics

// `void <expr>` is always valid; `await <expr>` only inside an async function.
function orphanFixes(
    call: ts.CallExpression | ts.NewExpression,
): ReadonlyArray<DiagnosticFix> {
    let sf = call.getSourceFile();
    let pos = call.getStart(sf);
    let fixes: DiagnosticFix[] = [
        {
            edits: [{ end: pos, fileName: sf.fileName, newText: 'void ', pos }],
            title: 'Ignore the result with `void`',
        },
    ];
    if (enclosingAsync(call)) {
        fixes.push({
            edits: [
                { end: pos, fileName: sf.fileName, newText: 'await ', pos },
            ],
            title: 'Await the promise',
        });
    }

    return fixes;
}

function orphanDiagnostic(
    call: ts.CallExpression | ts.NewExpression,
): Diagnostic {
    return {
        channel: 'async',
        fixes: orphanFixes(call),
        location: locationOf(call, call.getSourceFile()),
        message: `result of \`${calleeText(call)}()\` is neither awaited nor voided — rejections will be unhandled`,
        related: [],
    };
}

function fanOutDiagnostic(
    call: ts.CallExpression,
    aggregator: string,
): Diagnostic {
    return {
        channel: 'async',
        location: locationOf(call, call.getSourceFile()),
        message: `unbounded fan-out: \`Promise.${aggregator}\` over a dynamically-sized input — cap concurrency with a pool or bound the input`,
        related: [],
    };
}

// "Forward the signal" is only a safe generic edit for an overlay-cancellable
// call, whose signal rides an options object (`fetch(url, { signal })`). An app
// callee takes the signal positionally, so no generic edit is offered there.
function signalFix(
    env: Env,
    call: ts.CallExpression,
): ReadonlyArray<DiagnosticFix> | undefined {
    if (!overlayCancellable(env, call)) {
        return undefined;
    }

    let name: string | undefined = env.held.keys().next().value;

    if (!name) {
        return undefined;
    }

    return [
        optionFix(
            call,
            name === 'signal' ? 'signal' : `signal: ${name}`,
            'Forward the AbortSignal',
        ),
    ];
}

function cancellationDiagnostic(
    call: ts.CallExpression,
    fixes: ReadonlyArray<DiagnosticFix> | undefined,
): Diagnostic {
    return {
        channel: 'async',
        fixes,
        location: locationOf(call, call.getSourceFile()),
        message: `\`${calleeText(call)}()\` is awaited without the AbortSignal this function holds — the work cannot be cancelled`,
        related: [],
    };
}

function checkFanOut(
    env: Env,
    call: ts.CallExpression,
    out: Diagnostic[],
): void {
    let aggregator = aggregatorOf(call);
    if (!aggregator) {
        return;
    }

    let arg = call.arguments[0];
    if (!arg || isBoundedInput(env, arg)) {
        return;
    }

    out.push(fanOutDiagnostic(call, aggregator));
}

function checkOwnership(
    env: Env,
    call: ts.CallExpression | ts.NewExpression,
    out: Diagnostic[],
): void {
    if (isChainContinuation(call) || !producesPromise(env, call)) {
        return;
    }

    if (isOrphan(call) && !chainHandlesRejection(call)) {
        out.push(orphanDiagnostic(call));
    }
}

// A cancellable callee awaited without forwarding a signal the function holds
// leaves uncancellable work; a function holding no signal is never flagged.
function checkCancellation(
    env: Env,
    call: ts.CallExpression,
    out: Diagnostic[],
): void {
    if (
        env.held.size === 0 ||
        !callRequiresSignal(env, call) ||
        !isAwaited(call)
    ) {
        return;
    }

    if (!forwardsSignal(call, env.held)) {
        out.push(cancellationDiagnostic(call, signalFix(env, call)));
    }
}

// Walk one function body, never descending into nested function bodies (their own
// graph nodes). Every call is a fan-out candidate; promise-producing chain tops
// are ownership candidates.
function walk(env: Env, body: ts.Node, out: Diagnostic[]): void {
    let visit = (n: ts.Node): void => {
        if (isFunctionLike(n)) {
            return;
        }

        if (ts.isCallExpression(n)) {
            checkFanOut(env, n, out);
            checkCancellation(env, n, out);
        }

        if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
            checkOwnership(env, n, out);
            checkTimeout(env, n, out);
        }

        ts.forEachChild(n, visit);
    };

    ts.forEachChild(body, visit);
}


const createAsyncChannel = (): Channel<AsyncValue> => {
    let heldByFunction = new Map<FunctionInfo, HeldSignals>();
    let getHeldSignalNames = (
        checker: ts.TypeChecker,
        fn: FunctionInfo,
    ): HeldSignals => {
        let held = heldByFunction.get(fn);
        if (!held) {
            held = heldSignalNames(checker, fn.node);
            heldByFunction.set(fn, held);
        }

        return held;
    };

    let caches: Caches = { promiseTypes: new Map(), shadows: new Map() };
    // A function's answer is fixed for the snapshot; transfer asks it every
    // fixpoint round.
    let returnsByFunction = new Map<FunctionInfo, boolean>();
    let getReturnsPromise = (
        checker: ts.TypeChecker,
        fn: FunctionInfo,
    ): boolean => {
        let returns = returnsByFunction.get(fn);
        if (returns === undefined) {
            returns = returnsPromise(checker, fn.node, caches);
            returnsByFunction.set(fn, returns);
        }

        return returns;
    };

    return {
        bottom,
        diagnose(ctx: DiagnoseContext<AsyncValue>): ReadonlyArray<Diagnostic> {
            let body = bodyOf(ctx.fn.node);
            if (!body) {
                return [];
            }

            let env: Env = {
                checker: ctx.checker,
                fn: ctx.fn.node,
                held: getHeldSignalNames(ctx.checker, ctx.fn),
                heldSignalNames: (fn) => getHeldSignalNames(ctx.checker, fn),
                promiseTypes: caches.promiseTypes,
                resolveCall: ctx.resolveCall,
                summaryOf: ctx.summaryOf,
            },
                out: Diagnostic[] = [];
            walk(env, body, out);
            checkLoops(body, env.held, out, out);
            return out;
        },
        equals,
        name: 'async',
        // What transfer asks of each function (whether it returns a promise) and
        // what diagnose asks of each call that resolves to no analyzed function
        // (whether its type is a promise), asked together.
        prepare(ctx: PrepareContext): void {
            let leaves: (ts.CallExpression | ts.NewExpression)[] = [],
                visit = (n: ts.Node): void => {
                    if (isFunctionLike(n)) {
                        return;
                    }

                    if (
                        (ts.isCallExpression(n) || ts.isNewExpression(n)) &&
                        !isChainContinuation(n) &&
                        ctx.resolveCall(n).targets.length === 0
                    ) {
                        leaves.push(n);
                    }

                    ts.forEachChild(n, visit);
                };

            for (let fn of ctx.fns) {
                let body = bodyOf(fn.node);
                if (body) {
                    ts.forEachChild(body, visit);
                }
            }

            let returned = prefetchReturnTypes(
                ctx.checker,
                ctx.fns.filter((fn) => !returnsByFunction.has(fn)).map((fn) => fn.node),
                caches,
            ),
                called = leaves.length > 0 ? ctx.checker.getTypeAtLocation(leaves) : [];
            prefetchPromiseTypes(ctx.checker, [...returned, ...called], caches.promiseTypes);
        },
        transfer(ctx: TransferContext<AsyncValue>): Summary<AsyncValue> {
            let value = getReturnsPromise(ctx.checker, ctx.fn)
                ? promise()
                : bottom();
            return { fromCallbacks: new Set(), value };
        },
        widen,
    };
};


export { createAsyncChannel };
