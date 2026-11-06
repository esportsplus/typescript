import * as NodeFS from 'node:fs';

import * as ts from '../adapter';

import { isFunctionLike, locationOf } from '../kernel/ids';
import { catchRemainder } from './catch';
import { type CallLike, type Env, isBindingRef, originKey, valueOfType } from './env';
import { callEscape, escapeOf } from './escape';
import { type ExceptionOrigin, type ExceptionsValue, isEmpty, originsOf, render } from './value';

import type {
    CalleeResolution,
    DiagnoseContext,
    Diagnostic,
    DiagnosticRelated,
    FunctionInfo,
} from '../kernel/types';


// Channel `report` mode:
//  - "all":          throws AND every uncaught call.
//  - "consumers":    (default) uncaught calls only, and only when the throwing callee lives in a
//                    DIFFERENT package — a package's own throws are its contract, seen where a consumer calls in.
//  - "cross-module": like "consumers", but the boundary is the FILE.
const reportMode = (ctx: DiagnoseContext<ExceptionsValue>): string => {
    let cc = ctx.channelConfig;
    if (typeof cc === 'object' && cc !== null) {
        let r = (cc as Record<string, unknown>)['report'];
        if (typeof r === 'string') {
            return r;
        }
    }

    return 'consumers';
};


function consumersOnly(env: Env): boolean {
    return env.reportMode === 'consumers' || env.reportMode === 'cross-module';
}

function hasCauseArg(node: ts.NewExpression): boolean {
    return (node.arguments ?? []).some(
        (arg) =>
            ts.isObjectLiteralExpression(arg) &&
            arg.properties.some((p) => {
                let name = (p as { name?: ts.Node }).name;
                return name !== undefined && ts.isIdentifier(name) && name.text === 'cause';
            }),
    );
}


// Flag `catch (e) { … throw new X(…) }` without `{ cause }`: the caught error and its stack are dropped.
const checkErrorCause = (node: ts.Node, out: Diagnostic[]): void => {
    let scan = (m: ts.Node): void => {
        // Nested catches own their throws.
        if (isFunctionLike(m) || ts.isCatchClause(m)) {
            return;
        }

        if (ts.isThrowStatement(m) && m.expression && ts.isNewExpression(m.expression) && !hasCauseArg(m.expression)) {
            out.push({
                channel: 'exceptions',
                location: locationOf(m, m.getSourceFile()),
                message: 'Rethrow drops the caught error — pass `{ cause }` to preserve it',
                related: [],
            });
        }

        ts.forEachChild(m, scan);
    },
        visit = (n: ts.Node): void => {
            if (isFunctionLike(n)) {
                return;
            }

            if (ts.isCatchClause(n) && n.variableDeclaration) {
                ts.forEachChild(n.block, scan);
            }

            ts.forEachChild(n, visit);
        };

    ts.forEachChild(node, visit);
};


function normalizeSlashes(fileName: string): string {
    return fileName.replace(/\\/g, '/');
}


const packageRootCache = new Map<string, string>();


// Nearest ancestor directory containing a package.json.
function packageRootOf(fileName: string): string {
    let dir = normalizeSlashes(fileName),
        slash = dir.lastIndexOf('/');
    dir = slash >= 0 ? dir.slice(0, slash) : dir;
    let visited: string[] = [],
        root: string;
    for (let cur = dir; ; ) {
        let cached = packageRootCache.get(cur);
        if (cached !== undefined) {
            root = cached;
            break;
        }

        visited.push(cur);
        if (NodeFS.existsSync(`${cur}/package.json`)) {
            root = cur;
            break;
        }

        let up = cur.lastIndexOf('/');
        if (up <= 0) {
            root = cur;
            break;
        }

        cur = cur.slice(0, up);
    }

    for (let visitedDir of visited) {
        packageRootCache.set(visitedDir, root);
    }

    return root;
}

// Calls with no app target (overlay / external / unresolved) always cross the boundary.
function crossesBoundary(
    env: Env,
    ctx: DiagnoseContext<ExceptionsValue>,
    call: CallLike,
    homeOf: (fileName: string) => string,
): boolean {
    let res = env.resolveCall(call);
    if (res.targets.length === 0) {
        return true;
    }

    let home = homeOf(ctx.fn.fileName);
    return res.targets.some((t) => homeOf(t.fileName) !== home);
}

// False only when every throw behind `rem` is caught before reaching any call-graph root.
function reachesTop(env: Env, rem: ExceptionsValue): boolean {
    let u = env.unhandled;
    if (!u || !u.active) {
        return true;
    }

    return originsOf(rem).some((o) => u.origins.has(originKey(o)));
}


// Anchor each escape where it leaves the function: inside a catch, a bare rethrow of `binding`
// carries `remainder` (the un-discharged try set).
const walkDiagnostics = (
    env: Env,
    ctx: DiagnoseContext<ExceptionsValue>,
    node: ts.Node,
    binding: ts.Symbol | undefined,
    remainder: ExceptionsValue | undefined,
    out: Diagnostic[],
): void => {
    let homeOf = env.reportMode === 'cross-module' ? normalizeSlashes : packageRootOf,
        visit = (n: ts.Node): void => {
            if (isFunctionLike(n)) {
                return;
            }

            if (ts.isTryStatement(n)) {
                handleTry(env, ctx, n, binding, remainder, out);
                return;
            }

            if (ts.isThrowStatement(n)) {
                if (n.expression) {
                    // Boundary-gated modes report where a throwing callee is called, never where an error is produced.
                    if (!consumersOnly(env)) {
                        let rem = isBindingRef(env, n.expression, binding)
                            ? remainder
                            : valueOfType(env, env.typeAt(n.expression));
                        if (rem && !isEmpty(rem)) {
                            out.push(throwDiagnostic(ctx, n, rem));
                        }
                    }

                    ts.forEachChild(n.expression, visit);
                }

                return;
            }

            if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
                let rem = callEscape(env, n),
                    report = env.reportMode === 'all' || (crossesBoundary(env, ctx, n, homeOf) && reachesTop(env, rem));
                if (!isEmpty(rem) && report) {
                    out.push(callDiagnostic(env, ctx, n, rem));
                }
            }

            ts.forEachChild(n, visit);
        };

    ts.forEachChild(node, visit);
};


// tryBlock sites under a catch never escape directly; their remainder is attributed to rethrows in the catch.
function handleTry(
    env: Env,
    ctx: DiagnoseContext<ExceptionsValue>,
    n: ts.TryStatement,
    binding: ts.Symbol | undefined,
    remainder: ExceptionsValue | undefined,
    out: Diagnostic[],
): void {
    if (n.catchClause) {
        let tryEsc = escapeOf(env, n.tryBlock, binding),
            { bindSym, rem } = catchRemainder(env, n.catchClause, tryEsc, binding);
        walkDiagnostics(env, ctx, n.catchClause.block, bindSym, rem, out);
    }
    else {
        walkDiagnostics(env, ctx, n.tryBlock, binding, remainder, out);
    }

    if (n.finallyBlock) {
        walkDiagnostics(env, ctx, n.finallyBlock, binding, remainder, out);
    }
}

function callDiagnostic(
    env: Env,
    ctx: DiagnoseContext<ExceptionsValue>,
    call: CallLike,
    rem: ExceptionsValue,
): Diagnostic {
    let res = env.resolveCall(call),
        from = calleeDisplay(res, call),
        suffix = from ? ` (from ${from})` : '',
        origins = originsOf(rem);
    return {
        channel: 'exceptions',
        location: locationOf(call, call.getSourceFile()),
        message: `Call may throw ${render(rem)}${suffix} with no catch on the path to \`${ctx.fn.name}\``,
        related: origins.length > 0 ? relatedFromOrigins(origins) : buildRelated(res.targets),
    };
}

function throwDiagnostic(
    ctx: DiagnoseContext<ExceptionsValue>,
    node: ts.ThrowStatement,
    rem: ExceptionsValue,
): Diagnostic {
    return {
        channel: 'exceptions',
        location: locationOf(node, node.getSourceFile()),
        message: `Throw may throw ${render(rem)} with no catch on the path to \`${ctx.fn.name}\``,
        related: [],
    };
}

function relatedFromOrigins(origins: ReadonlyArray<ExceptionOrigin>): DiagnosticRelated[] {
    return origins.map((o) => ({
        location: { column: o.column, end: o.end, fileName: o.fileName, line: o.line, pos: o.pos },
        message: o.text,
    }));
}

function buildRelated(targets: ReadonlyArray<FunctionInfo>): ReadonlyArray<DiagnosticRelated> {
    return targets.map((t) => ({
        location: locationOf(t.node, t.sourceFile),
        message: `may throw here in ${t.name}`,
    }));
}


const calleeDisplay = (res: CalleeResolution, call: CallLike): string | undefined => {
    if (res.overlay) {
        return res.overlay.symbol;
    }

    if (res.targets[0]) {
        return res.targets[0].name;
    }

    let callee = call.expression;
    if (ts.isPropertyAccessExpression(callee)) {
        return callee.getText();
    }

    return ts.isIdentifier(callee) ? callee.text : undefined;
};


export { calleeDisplay, checkErrorCause, reportMode, walkDiagnostics };
