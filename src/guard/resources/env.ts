import * as ts from '../adapter';

import { type CallLike, containsMatch, isAssignment, isCallLike, strip } from './ast';
import { overlayThrows } from '../exceptions/channel';
import { type ExceptionsValue, isEmpty } from '../exceptions/value';
import { paramSymbols } from '../kernel/ast';
import type { ResourcesValue } from './value';

import type { CalleeResolution, FunctionInfo, Summary, TransferContext } from '../kernel/types';


// The raw per-symbol overlay entry (see overlay/base/resources.jsonc). `releasedBy` is a
// free function/sibling call by bare name, or a method on the tracked value as "#close";
// `pairKey` lists argument indices that must match between acquire and release.
type ResourceEntry = {
    acquires?: unknown;
    informational?: unknown;
    ownsParams?: unknown;
    pairKey?: unknown;
    releasedBy?: unknown;
};

type Acquire = {
    readonly kind: 'handle' | 'pair';
    readonly label: string;
    readonly pairKey: ReadonlyArray<number> | undefined;
    readonly releasedBy: string | undefined;
};

type Env = {
    readonly checker: ts.TypeChecker;
    // `hasDispose` answers by type id, async members included and not; fixed for the program snapshot.
    readonly disposable: readonly [Map<number, boolean>, Map<number, boolean>];
    readonly fn: FunctionInfo;
    readonly logDegrade: (message: string) => void;
    readonly paramSymbols: Map<ts.Symbol, number> | undefined;
    readonly peerThrows: (fnId: string) => boolean;
    readonly resolveCall: (call: CallLike) => CalleeResolution;
    readonly resolveExceptions: (call: CallLike) => CalleeResolution;
    readonly summaryOf: (fn: FunctionInfo) => Summary<ResourcesValue>;
};


const refsSym = (env: Env, expr: ts.Expression, sym: ts.Symbol): boolean => {
    let e = strip(expr);

    return ts.isIdentifier(e) && env.checker.getSymbolAtLocation(e) === sym;
};

// The identifiers `refsSym` is asked about, resolved in one batch to save a tsgo round-trip
// per identifier; the memoized checker then answers the walks.
const prefetchOperands = (checker: ts.TypeChecker, files: Iterable<ts.SourceFile>): void => {
    let out: ts.Node[] = [],
        add = (expr: ts.Expression | undefined): void => {
            if (!expr) {
                return;
            }

            let e = strip(expr);

            if (ts.isIdentifier(e)) {
                out.push(e);
            }
        },
        visit = (n: ts.Node): void => {
            if (isCallLike(n)) {
                for (let arg of n.arguments ?? []) {
                    add(arg);
                }

                if (ts.isPropertyAccessExpression(n.expression) || ts.isElementAccessExpression(n.expression)) {
                    add(n.expression.expression);
                }
            }
            else if (isAssignment(n)) {
                add(n.right);
            }
            else if (ts.isVariableDeclaration(n)) {
                add(n.initializer);
            }
            else if (ts.isReturnStatement(n) || ts.isExpressionStatement(n)) {
                add(n.expression);
            }

            ts.forEachChild(n, visit);
        };

    for (let file of files) {
        ts.forEachChild(file, visit);
    }

    if (out.length > 0) {
        checker.getSymbolAtLocation(out);
    }
};

// The handle carried inside an object literal or other argument (`this.pending.set(id, { timer })`),
// which the identifier-only `refsSym` cannot see.
const refsSymDeep = (env: Env, node: ts.Node, sym: ts.Symbol): boolean => {
    return containsMatch(node, (n) => {
        // Shorthand properties resolve to the value binding, not the property.
        if (ts.isShorthandPropertyAssignment(n)) {
            return env.checker.getShorthandAssignmentValueSymbol(n) === sym;
        }

        return ts.isIdentifier(n) && env.checker.getSymbolAtLocation(n) === sym;
    }, true, (n) => !ts.isShorthandPropertyAssignment(n));
};

// A throwing call between an acquire and its release is a path on which the release is skipped:
// an overlay-modeled thrower, an app callee with a non-empty exceptions summary, or (pessimist) unresolved.
const callCanThrow = (env: Env, call: CallLike): boolean => {
    let res = env.resolveExceptions(call);

    if (res.overlay) {
        return overlayThrows(res.overlay.entry);
    }

    if (res.targets.length > 0) {
        return res.targets.some((t) => env.peerThrows(t.id));
    }

    return res.unresolved;
};

// The checker names `Symbol.dispose`/`Symbol.asyncDispose` members "__@dispose@N" / "__@asyncDispose@N".
const hasDispose = (env: Env, node: ts.Node, includeAsync: boolean): boolean => {
    let type = env.checker.getTypeAtLocation(node);

    if (!type) {
        return false;
    }

    let cache = env.disposable[includeAsync ? 1 : 0],
        cached = cache.get(type.id);

    if (cached !== undefined) {
        return cached;
    }

    let result = env.checker.getPropertiesOfType(type).some((prop) =>
        prop.name.startsWith('__@dispose') || (includeAsync && prop.name.startsWith('__@asyncDispose'))
    );

    cache.set(type.id, result);

    return result;
};

const makeEnv = (
    ctx: TransferContext<ResourcesValue>,
    logDegrade: (message: string) => void,
    includeParamSymbols: boolean,
    disposable: Env['disposable'],
): Env => {
    return {
        checker: ctx.checker,
        disposable,
        fn: ctx.fn,
        logDegrade,
        paramSymbols: includeParamSymbols ? paramSymbols(ctx.checker, ctx.fn.node) : undefined,
        peerThrows: (fnId) => {
            let value = ctx.peerSummaryValue('exceptions', fnId);

            return value !== undefined && !isEmpty(value as ExceptionsValue);
        },
        resolveCall: ctx.resolveCall,
        resolveExceptions: (call) => ctx.resolveCallFor('exceptions', call),
        summaryOf: ctx.summaryOf,
    };
};


export {
    type Acquire,
    callCanThrow,
    type Env,
    hasDispose,
    makeEnv,
    prefetchOperands,
    refsSym,
    refsSymDeep,
    type ResourceEntry,
};
