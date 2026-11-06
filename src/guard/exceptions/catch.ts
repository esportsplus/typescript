import * as ts from '../adapter';

import { isFunctionLike } from '../kernel/ids';
import { bindingSymOf, type Env, isBindingRef } from './env';
import { type ExceptionsValue, subtract, TOP_KEY } from './value';


// What a try body leaks through its catch: the try escapes minus what the catch discharges.
const catchRemainder = (
    env: Env,
    cc: ts.CatchClause,
    tryEsc: ExceptionsValue,
    binding: ts.Symbol | undefined,
): { bindSym: ts.Symbol | undefined; rem: ExceptionsValue } => {
    let bindSym = bindingSymOf(env, cc) ?? binding;
    return { bindSym, rem: subtract(tryEsc, dischargedKeys(env, cc, tryEsc, bindSym)) };
};


// The try keys minus what the catch rethrows. Bare rethrows under `instanceof` narrowing rethrow
// only the consistent types; unconditional/unresolvable rethrows rethrow everything.
function dischargedKeys(
    env: Env,
    cc: ts.CatchClause,
    tryEsc: ExceptionsValue,
    bindSym: ts.Symbol | undefined,
): Set<string> {
    if (tryEsc.top) {
        return new Set();
    }

    let allKeys = new Set(tryEsc.types.keys()),
        rethrows: ts.ThrowStatement[] = [],
        find = (n: ts.Node): void => {
            if (isFunctionLike(n)) {
                return;
            }

            if (ts.isThrowStatement(n) && n.expression && isBindingRef(env, n.expression, bindSym)) {
                rethrows.push(n);
            }

            ts.forEachChild(n, find);
        };

    ts.forEachChild(cc.block, find);
    if (rethrows.length === 0) {
        return allKeys;
    }

    let rethrown = new Set<string>();
    for (let rt of rethrows) {
        let g = guardsFor(env, rt, cc.block, bindSym);
        if (g.unresolved || (g.positives.length === 0 && g.negatives.length === 0)) {
            return new Set();
        }

        for (let key of allKeys) {
            let c = env.typeTable.get(key) ?? resolveKeyType(env, key);
            // Untestable subtype: conservatively assume rethrown.
            if (!c) {
                rethrown.add(key);
                continue;
            }

            // `instanceof` is nominal, so sibling empty error classes (structurally equal) never discharge each other.
            if (g.positives.every((p) => isSubclassOf(c, p)) && g.negatives.every((neg) => !isSubclassOf(c, neg))) {
                rethrown.add(key);
            }
        }
    }

    return new Set([...allKeys].filter((key) => !rethrown.has(key)));
}

// `instanceof` constraints on the binding at a rethrow, from enclosing `if` branches.
// `unresolved` when a guard is not a plain instanceof of the binding.
function guardsFor(
    env: Env,
    rethrow: ts.ThrowStatement,
    catchBlock: ts.Block,
    bindSym: ts.Symbol | undefined,
): { positives: ts.Type[]; negatives: ts.Type[]; unresolved: boolean } {
    let positives: ts.Type[] = [],
        negatives: ts.Type[] = [],
        unresolved = false,
        child: ts.Node = rethrow,
        parent = rethrow.parent,
        stop = catchBlock.parent;
    while (parent && parent !== stop) {
        if (ts.isIfStatement(parent) && (child === parent.thenStatement || child === parent.elseStatement)) {
            let info = parseInstanceof(env, parent.expression, bindSym);
            if (!info) {
                unresolved = true;
            }
            else if ((child === parent.thenStatement) === info.positive) {
                positives.push(info.type);
            }
            else {
                negatives.push(info.type);
            }
        }

        // `if (e instanceof Foo) return;` before a fall-through `throw e` peels Foo off, like an `else`.
        if (ts.isBlock(parent)) {
            for (let stmt of parent.statements) {
                if (stmt === child) {
                    break;
                }

                let g = guardExit(env, stmt, bindSym);
                if (g) {
                    (g.positive ? positives : negatives).push(g.type);
                }
            }
        }

        child = parent;
        parent = parent.parent;
    }

    return { negatives, positives, unresolved };
}

// Parse `e instanceof T` / `!(e instanceof T)`; `positive` = a true condition means "e IS T".
function parseInstanceof(
    env: Env,
    expr: ts.Expression,
    bindSym: ts.Symbol | undefined,
): { type: ts.Type; positive: boolean } | undefined {
    if (ts.isParenthesizedExpression(expr)) {
        return parseInstanceof(env, expr.expression, bindSym);
    }

    if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.ExclamationToken) {
        let inner = parseInstanceof(env, expr.operand, bindSym);
        return inner ? { positive: !inner.positive, type: inner.type } : undefined;
    }

    if (!ts.isBinaryExpression(expr) || expr.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword) {
        return undefined;
    }

    if (!isBindingRef(env, expr.left, bindSym)) {
        return undefined;
    }

    let rhsType = env.typeAt(expr.right);
    if (!rhsType) {
        return undefined;
    }

    let ctorSig = env.checker.getSignaturesOfType(rhsType, ts.SignatureKind.Construct)[0],
        type = ctorSig ? (env.checker.getReturnTypeOfSignature(ctorSig) ?? rhsType) : rhsType;
    return { positive: true, type };
}

// A preceding else-less `if (e instanceof T) { <exits> }` narrows the binding on the fall-through path.
function guardExit(
    env: Env,
    stmt: ts.Statement,
    bindSym: ts.Symbol | undefined,
): { type: ts.Type; positive: boolean } | undefined {
    if (!ts.isIfStatement(stmt) || stmt.elseStatement || !exits(stmt.thenStatement)) {
        return undefined;
    }

    let info = parseInstanceof(env, stmt.expression, bindSym);
    return info ? { positive: !info.positive, type: info.type } : undefined;
}

function exits(stmt: ts.Statement): boolean {
    if (ts.isBlock(stmt)) {
        let last = stmt.statements.at(-1);
        return last ? exits(last) : false;
    }

    return (
        ts.isReturnStatement(stmt) ||
        ts.isThrowStatement(stmt) ||
        ts.isBreakStatement(stmt) ||
        ts.isContinueStatement(stmt)
    );
}

// Types that arrived through a callee summary are absent from the local type table; recover
// them by resolving the key's (`file:qname`) trailing identifier in the function's scope.
function resolveKeyType(env: Env, key: string): ts.Type | undefined {
    if (key === TOP_KEY) {
        return undefined;
    }

    let qname = key.slice(key.indexOf(':') + 1),
        simple = qname.slice(qname.lastIndexOf('.') + 1);
    if (!/^[A-Za-z_$][\w$]*$/.test(simple)) {
        return undefined;
    }

    let sym = env.checker.resolveName(simple, ts.SymbolFlags.Type | ts.SymbolFlags.Value, env.fn.node, false);
    if (!sym) {
        return undefined;
    }

    let t = env.checker.getDeclaredTypeOfSymbol(sym);
    if (t) {
        env.typeTable.set(key, t);
    }

    return t;
}

// Nominal `extends`-chain test, matching `instanceof` rather than structural assignability.
function isSubclassOf(c: ts.Type, base: ts.Type, seen = new Set<ts.Type>()): boolean {
    if (c === base) {
        return true;
    }

    let cs = c.getSymbol();
    if (cs && cs === base.getSymbol()) {
        return true;
    }

    if (seen.has(c)) {
        return false;
    }

    seen.add(c);
    return ((c as ts.InterfaceType).getBaseTypes() ?? []).some((b) => isSubclassOf(b, base, seen));
}


export { catchRemainder };
