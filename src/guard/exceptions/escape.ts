import * as ts from '../adapter';

import { isAwaited } from '../kernel/ast';
import { isFunctionLike } from '../kernel/ids';
import { catchRemainder } from './catch';
import { deriveThrows } from './derive';
import {
    type CallLike,
    type Env,
    type ExceptionsOverlayEntry,
    type ImportInfo,
    isBindingRef,
    valueOfType,
} from './env';
import { bottom, type ExceptionsValue, join, originOf, single, withOrigin } from './value';

import type { CalleeResolution } from '../kernel/types';


// Does not descend into nested function bodies (their own graph nodes). A bare rethrow of
// `binding` (the enclosing catch variable) contributes nothing: the try remainder carries it.
const escapeOf = (env: Env, node: ts.Node, binding: ts.Symbol | undefined): ExceptionsValue => {
    let cached = env.escapeCache?.get(node)?.get(binding);
    if (cached) {
        return cached;
    }

    let acc = bottom(),
        visit = (n: ts.Node): void => {
            if (isFunctionLike(n)) {
                return;
            }

            if (ts.isTryStatement(n)) {
                acc = join(acc, tryEscape(env, n, binding));
                return;
            }

            if (ts.isThrowStatement(n)) {
                if (n.expression) {
                    if (!isBindingRef(env, n.expression, binding)) {
                        let thrown = valueOfType(env, env.typeAt(n.expression));
                        acc = join(acc, withOrigin(thrown, originOf(n, n.getSourceFile())));
                    }

                    ts.forEachChild(n.expression, visit);
                }

                return;
            }

            if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
                acc = join(acc, callEscape(env, n));
            }

            ts.forEachChild(n, visit);
        };

    ts.forEachChild(node, visit);
    if (env.escapeCache) {
        let bindings = env.escapeCache.get(node);
        if (!bindings) {
            bindings = new Map();
            env.escapeCache.set(node, bindings);
        }

        bindings.set(binding, acc);
    }

    return acc;
};


function tryEscape(env: Env, node: ts.TryStatement, binding: ts.Symbol | undefined): ExceptionsValue {
    let result = escapeOf(env, node.tryBlock, binding);
    if (node.catchClause) {
        let { bindSym, rem } = catchRemainder(env, node.catchClause, result, binding);
        result = join(rem, escapeOf(env, node.catchClause.block, bindSym));
    }

    // A finally is never a sink: its escapes are added unconditionally.
    if (node.finallyBlock) {
        result = join(result, escapeOf(env, node.finallyBlock, binding));
    }

    return result;
}


const callEscape = (env: Env, call: CallLike): ExceptionsValue => {
    let cached = env.callCache?.get(call);
    if (cached) {
        return cached;
    }

    detectParamCall(env, call);
    let res = env.resolveCall(call),
        v = bottom();
    for (let target of res.targets) {
        let s = env.summaryOf(target);
        v = join(v, s.value);
        for (let i of s.fromCallbacks) {
            v = joinFunctionArgs(env, res, i, v);
        }
    }

    if (res.overlay) {
        v = join(v, overlayValue(env, res, call));
    }
    // No app targets and no overlay model: derive a third-party leaf from its installed JavaScript.
    else if (res.targets.length === 0) {
        let derived = deriveForCall(env, call);
        if (derived) {
            v = join(v, derived);
        }
    }

    // An unresolved callee stays effect-free: modeling it as an unknown throw would flag every
    // higher-order/dynamic call; callback parameters are covered by the callback-conditional summary.
    env.callCache?.set(call, v);
    return v;
};


function joinFunctionArgs(env: Env, res: CalleeResolution, index: number, v: ExceptionsValue): ExceptionsValue {
    for (let f of res.functionArgs.get(index) ?? []) {
        v = join(v, env.summaryOf(f).value);
    }

    return v;
}

function deriveForCall(env: Env, call: CallLike): ExceptionsValue | undefined {
    let info = importInfoForCall(env, call);
    if (!info) {
        return undefined;
    }

    let summary = deriveThrows(env.throwIndex, {
        awaited: ts.isCallExpression(call) && isAwaited(call),
        exportName: info.exportName,
        importerFileName: call.getSourceFile().fileName,
        memberName: info.memberName,
        specifier: info.specifier,
    });
    if (!summary) {
        return undefined;
    }

    let v = bottom();
    for (let [cls, origins] of summary.classes) {
        let cv = namedValue(env, cls, call);
        for (let origin of origins) {
            cv = withOrigin(cv, origin);
        }

        v = join(v, cv);
    }

    return v;
}

function importInfoForCall(env: Env, call: CallLike): ImportInfo | undefined {
    let imports = env.importsFor(call.getSourceFile()),
        callee = call.expression;
    if (ts.isIdentifier(callee)) {
        return imports.get(callee.text);
    }

    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
        let imported = imports.get(callee.expression.text);
        return imported?.isNamespace ? { ...imported, exportName: callee.name.text } : undefined;
    }

    return undefined;
}

function overlayValue(env: Env, res: CalleeResolution, call: CallLike): ExceptionsValue {
    let entry = (res.overlay?.entry ?? {}) as ExceptionsOverlayEntry,
        v = bottom();
    if (Array.isArray(entry.exceptions)) {
        for (let name of entry.exceptions) {
            if (typeof name === 'string') {
                v = join(v, namedValue(env, name, call));
            }
        }
    }

    if (Array.isArray(entry.exceptionsFromCallbacks)) {
        for (let i of entry.exceptionsFromCallbacks) {
            if (typeof i === 'number') {
                v = joinFunctionArgs(env, res, i, v);
            }
        }
    }

    return v;
}

// Resolve an overlay/JSDoc type name in scope so its key matches thrown values; else the raw name.
function namedValue(env: Env, name: string, location: ts.Node): ExceptionsValue {
    let type = env.namedTypeAt(name, location);
    return type ? valueOfType(env, type) : single(name, name);
}

// Calling one of the function's own parameters inherits that parameter's effect (one level of conditional summary).
function detectParamCall(env: Env, call: CallLike): void {
    if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) {
        return;
    }

    let sym = env.checker.getSymbolAtLocation(call.expression),
        idx = sym ? env.paramSymbols.get(sym) : undefined;
    if (idx !== undefined) {
        env.fromCallbacks.add(idx);
    }
}


export { callEscape, escapeOf };
