import * as ts from '../adapter';

import { type CallLike, containsMatch, isAssignment, isCallLike, isExitStatement, isThisRooted } from './ast';
import { type Acquire, callCanThrow, type Env, refsSym, refsSymDeep, type ResourceEntry } from './env';
import { bodyOf } from '../kernel/ast';
import { isFunctionLike } from '../kernel/ids';


type Outcome = 'safe' | 'leak' | 'degrade';


const DISPOSE_METHODS = new Set(['close', 'destroy', 'disconnect', 'dispose', 'release', 'unsubscribe']);

const FREE_RELEASERS = new Set(['clearImmediate', 'clearInterval', 'clearTimeout']);

// Container/escape methods that make a tracked value opaque (v1 stops tracking).
const OPAQUE_METHODS = new Set(['add', 'append', 'enqueue', 'push', 'set', 'unshift']);


const isDischargeCall = (
    expr: ts.Node,
    acq: Acquire | undefined,
    refs: (expr: ts.Expression) => boolean,
): boolean => {
    if (!ts.isCallExpression(expr)) {
        return false;
    }

    let callee = expr.expression,
        releasedBy = acq?.releasedBy;

    if (ts.isIdentifier(callee)) {
        let isFree =
            FREE_RELEASERS.has(callee.text) ||
            (releasedBy !== undefined && !releasedBy.startsWith('#') && callee.text === releasedBy),
            arg = expr.arguments?.[0];

        return isFree && arg !== undefined && refs(arg);
    }

    if (ts.isPropertyAccessExpression(callee)) {
        if (!refs(callee.expression)) {
            return false;
        }

        let method = callee.name.text;

        return DISPOSE_METHODS.has(method) || releasedBy === `#${method}`;
    }

    if (ts.isElementAccessExpression(callee)) {
        if (!refs(callee.expression)) {
            return false;
        }

        let argx = callee.argumentExpression;

        return (
            argx !== undefined &&
            ts.isPropertyAccessExpression(argx) &&
            (argx.name.text === 'dispose' || argx.name.text === 'asyncDispose')
        );
    }

    return false;
};


function isDischargeOf(env: Env, expr: ts.Node, sym: ts.Symbol, acq: Acquire | undefined): boolean {
    return isDischargeCall(expr, acq, (e) => refsSym(env, e, sym));
}

// A call whose argument at an ownership-taking index refers to `sym`.
function callOwnsArg(env: Env, call: CallLike, sym: ts.Symbol): boolean {
    let indices: number[] = [];

    call.arguments?.forEach((arg, i) => {
        if (refsSym(env, arg, sym)) {
            indices.push(i);
        }
    });

    if (indices.length === 0) {
        return false;
    }

    let res = env.resolveCall(call),
        entry = res.overlay?.entry as ResourceEntry | undefined;

    if (Array.isArray(entry?.ownsParams) && entry.ownsParams.some((p) => typeof p === 'number' && indices.includes(p))) {
        return true;
    }

    return res.targets.some((target) => {
        let owned = env.summaryOf(target).value.ownsParams;

        return indices.some((i) => owned.has(i));
    });
}

// Ownership leaves the function: returned, stored on this/an object that outlives the call,
// or handed to an ownership-taking parameter.
function isTransferExpr(env: Env, expr: ts.Expression, sym: ts.Symbol): boolean {
    if (
        isAssignment(expr) &&
        (ts.isPropertyAccessExpression(expr.left) || ts.isElementAccessExpression(expr.left)) &&
        refsSym(env, expr.right, sym)
    ) {
        return true;
    }

    if (!isCallLike(expr)) {
        return false;
    }

    // A collection mutator on a `this`-rooted container is the same escape as `this.x[k] = handle`.
    return (
        callOwnsArg(env, expr, sym) ||
        (ts.isCallExpression(expr) &&
            ts.isPropertyAccessExpression(expr.expression) &&
            OPAQUE_METHODS.has(expr.expression.name.text) &&
            isThisRooted(expr.expression.expression) &&
            expr.arguments.some((a) => refsSymDeep(env, a, sym)))
    );
}

function statementDischargesOrTransfers(env: Env, s: ts.Statement, sym: ts.Symbol, acq: Acquire | undefined): boolean {
    if (ts.isReturnStatement(s)) {
        return s.expression !== undefined && (refsSym(env, s.expression, sym) || isTransferExpr(env, s.expression, sym));
    }

    if (ts.isExpressionStatement(s)) {
        return isDischargeOf(env, s.expression, sym, acq) || isTransferExpr(env, s.expression, sym);
    }

    return false;
}

// A discharge in a `finally` runs on every path, throwing ones included; "guarding the
// acquire" is approximated by lexical position (acquire before the finally).
function finallyDischarges(env: Env, sym: ts.Symbol, acq: Acquire | undefined, declStmt: ts.Node, body: ts.Node): boolean {
    let sf = env.fn.sourceFile,
        declStart = declStmt.getStart(sf);

    return containsMatch(body, (n) =>
        ts.isTryStatement(n) &&
        n.finallyBlock !== undefined &&
        declStart < n.finallyBlock.getStart(sf) &&
        containsMatch(n.finallyBlock, (m) => isCallLike(m) && isDischargeOf(env, m, sym, acq))
    );
}

// A same-block discharge/transfer after the acquire, reached with no intervening early exit and
// no intervening call that can throw (a bypass path on which the release never runs).
function firstGuaranteed(env: Env, sym: ts.Symbol, acq: Acquire | undefined, declStmt: ts.Node, block: ts.Block): boolean {
    let stmts = block.statements,
        idx = stmts.findIndex((s) => s === declStmt);

    if (idx < 0) {
        return false;
    }

    for (let s of stmts.slice(idx + 1)) {
        if (statementDischargesOrTransfers(env, s, sym, acq)) {
            return true;
        }

        if (containsMatch(s, isExitStatement) || containsMatch(s, (n) => isCallLike(n) && callCanThrow(env, n))) {
            return false;
        }
    }

    return false;
}

// A tracked value flowing somewhere v1 cannot follow: pushed into a container or aliased.
function hasOpaqueUse(env: Env, sym: ts.Symbol, body: ts.Node): boolean {
    return containsMatch(body, (n) =>
        (ts.isCallExpression(n) &&
            ts.isPropertyAccessExpression(n.expression) &&
            OPAQUE_METHODS.has(n.expression.name.text) &&
            n.arguments.some((arg) => refsSym(env, arg, sym))) ||
        (isAssignment(n) && ts.isIdentifier(n.left) && refsSym(env, n.right, sym)) ||
        (ts.isVariableDeclaration(n) && n.initializer !== undefined && refsSym(env, n.initializer, sym))
    );
}

// Presence-based: a handle captured by a nested closure (e.g. a returned teardown) to be released
// later, mirroring how a listener pair release is accepted in a closure.
function releasedInClosure(env: Env, sym: ts.Symbol, acq: Acquire | undefined, body: ts.Node): boolean {
    return containsMatch(
        body,
        (n) => n !== body && isFunctionLike(n) && containsMatch(n, (m) => isCallLike(m) && isDischargeOf(env, m, sym, acq), true),
        true,
        (n) => n === body || !isFunctionLike(n),
    );
}


const handleOutcome = (env: Env, acq: Acquire, sym: ts.Symbol, declStmt: ts.Node, block: ts.Block, body: ts.Node): Outcome => {
    if (
        finallyDischarges(env, sym, acq, declStmt, body) ||
        firstGuaranteed(env, sym, acq, declStmt, block) ||
        releasedInClosure(env, sym, acq, body)
    ) {
        return 'safe';
    }

    return hasOpaqueUse(env, sym, body) ? 'degrade' : 'leak';
};


// Presence-based (v1): any discharging/transfer use marks ownership, the conservative direction
// for silencing callers. A bare `return param` hands the resource back to the still-accountable caller.
function ownsParam(env: Env, sym: ts.Symbol, body: ts.Node): boolean {
    return containsMatch(body, (n) => {
        if (isCallLike(n)) {
            return isDischargeOf(env, n, sym, undefined) || isTransferExpr(env, n, sym);
        }

        return ts.isBinaryExpression(n) && isTransferExpr(env, n, sym);
    });
}


const computeOwnership = (env: Env): Set<number> => {
    let body = bodyOf(env.fn.node),
        owned = new Set<number>();

    if (!body) {
        return owned;
    }

    for (let [sym, index] of env.paramSymbols ?? []) {
        if (ownsParam(env, sym, body)) {
            owned.add(index);
        }
    }

    return owned;
};


export { computeOwnership, handleOutcome, isDischargeCall };
