import * as ts from '../adapter';

import {
    bindingDeclOf,
    type CallLike,
    classMembers,
    className,
    containsMatch,
    enclosingStatement,
    forEachOwnNode,
    isAssignment,
    isCallLike,
    isInitializer,
    isThisProperty,
    isUsingList,
    strip,
} from './ast';
import { handleOutcome, isDischargeCall } from './discharge';
import { type Acquire, type Env, hasDispose, type ResourceEntry } from './env';
import { tryFinallyFix, usingFix } from './fixes';
import { bodyOf } from '../kernel/ast';
import { locationOf } from '../kernel/ids';

import type { Diagnostic, DiagnosticFix } from '../kernel/types';


function parsePairKey(raw: unknown): ReadonlyArray<number> | undefined {
    if (!Array.isArray(raw)) {
        return undefined;
    }

    let out = raw.filter((v): v is number => typeof v === 'number' && Number.isInteger(v));

    return out.length > 0 ? out : undefined;
}


const acquireAt = (env: Env, call: CallLike): Acquire | undefined => {
    let res = env.resolveCall(call);

    if (res.overlay) {
        let entry = res.overlay.entry as ResourceEntry;

        if (entry.informational) {
            return undefined;
        }

        if (typeof entry.acquires === 'string') {
            let pairKey = parsePairKey(entry.pairKey);

            return {
                kind: pairKey ? 'pair' : 'handle',
                label: entry.acquires,
                pairKey,
                releasedBy: typeof entry.releasedBy === 'string' ? entry.releasedBy : undefined,
            };
        }
    }

    // A value typed Disposable/AsyncDisposable is a resource regardless of overlay.
    if (isInitializer(call) && hasDispose(env, call, true)) {
        return { kind: 'handle', label: 'Disposable', pairKey: undefined, releasedBy: undefined };
    }

    return undefined;
};


// The binding an acquire flows into: `using` (self-discharging), a plain single variable, or unbound.
function handleBinding(env: Env, call: CallLike): { using: true } | { using: false; sym: ts.Symbol } | undefined {
    let decl = bindingDeclOf(call);

    if (!decl || !ts.isIdentifier(decl.name)) {
        return undefined;
    }

    if (isUsingList(decl.parent)) {
        return { using: true };
    }

    let sym = env.checker.getSymbolAtLocation(decl.name);

    return sym ? { sym, using: false } : undefined;
}

function isReleaseCallForPair(node: ts.Node, acq: Acquire, acquireCall: CallLike, acquireExpressionText: string | undefined): boolean {
    if (!ts.isCallExpression(node) || acq.releasedBy === undefined) {
        return false;
    }

    let callee = node.expression;

    if (
        !ts.isPropertyAccessExpression(callee) ||
        !ts.isPropertyAccessExpression(acquireCall.expression) ||
        callee.name.text !== acq.releasedBy ||
        acquireExpressionText === undefined ||
        callee.expression.getText() !== acquireExpressionText
    ) {
        return false;
    }

    return (acq.pairKey ?? []).every((i) => {
        let a = node.arguments?.[i],
            b = acquireCall.arguments?.[i];

        return a !== undefined && b !== undefined && a.getText() === b.getText();
    });
}

function hasMatchingRelease(env: Env, acquireCall: CallLike, acq: Acquire): boolean {
    let body = bodyOf(env.fn.node);

    if (!body) {
        return false;
    }

    let acqCallee = acquireCall.expression,
        acquireExpressionText = ts.isPropertyAccessExpression(acqCallee) ? acqCallee.expression.getText() : undefined;

    // A listener registered on mount is commonly removed in a returned teardown closure (effect-cleanup style).
    return containsMatch(body, (n) => isReleaseCallForPair(n, acq, acquireCall, acquireExpressionText), true);
}

// True when any class member (dispose/teardown method, the constructor's error path, ...) discharges `this.<field>`.
function classDischargesField(cls: ts.Node, field: string, acq: Acquire | undefined): boolean {
    let refsThisField = (expr: ts.Expression): boolean => {
        let e = strip(expr);

        return isThisProperty(e) && e.name.text === field;
    };

    return classMembers(cls).some((member) => {
        let body = (member as { body?: ts.Node }).body;

        return body !== undefined && containsMatch(body, (n) => isDischargeCall(n, acq, refsThisField));
    });
}

// Resources stored on `this` in the constructor body or class field initializers.
function classFieldAcquires(
    env: Env,
    cls: ts.Node,
    ctorBody: ts.Node | undefined,
): ReadonlyArray<{ field: string; node: ts.Node; acq: Acquire }> {
    let out: { field: string; node: ts.Node; acq: Acquire }[] = [],
        addIfHandle = (value: ts.Expression, field: string, node: ts.Node): void => {
            let init = strip(value);

            if (isCallLike(init)) {
                let acq = acquireAt(env, init);

                if (acq?.kind === 'handle') {
                    out.push({ acq, field, node });
                }
            }
        };

    for (let member of classMembers(cls)) {
        if (ts.isPropertyDeclaration(member) && member.initializer && ts.isIdentifier(member.name)) {
            addIfHandle(member.initializer, member.name.text, member);
        }
    }

    if (ctorBody) {
        forEachOwnNode(ctorBody, (n) => {
            if (isAssignment(n) && isThisProperty(n.left)) {
                addIfHandle(n.right, n.left.name.text, n);
            }
        });
    }

    return out;
}

function leakDiagnostic(node: ts.Node, acq: Acquire, why: string, fixes?: ReadonlyArray<DiagnosticFix>): Diagnostic {
    return {
        channel: 'resources',
        fixes,
        location: locationOf(node, node.getSourceFile()),
        message: `\`${acq.label}\` resource can leak — ${why}`,
        related: [],
    };
}

// addEventListener(type, handler, options): `{ once: true }` and `{ signal }` both remove the
// listener on their own, so it cannot outlive its cleanup.
function selfRemovingListener(call: CallLike): boolean {
    let options = call.arguments?.[2];

    if (!options || !ts.isObjectLiteralExpression(options)) {
        return false;
    }

    return options.properties.some((p) => {
        if (ts.isShorthandPropertyAssignment(p)) {
            return ts.isIdentifier(p.name) && p.name.text === 'signal';
        }

        return (
            ts.isPropertyAssignment(p) &&
            ts.isIdentifier(p.name) &&
            ((p.name.text === 'once' && p.initializer.kind === ts.SyntaxKind.TrueKeyword) || p.name.text === 'signal')
        );
    });
}


const diagnoseAcquire = (env: Env, call: CallLike, acq: Acquire, out: Diagnostic[]): void => {
    if (acq.kind === 'pair') {
        if (!selfRemovingListener(call) && !hasMatchingRelease(env, call, acq)) {
            out.push(leakDiagnostic(call, acq, `no matching \`${acq.releasedBy ?? 'release'}\` on every path`));
        }

        return;
    }

    let binding = handleBinding(env, call);

    if (!binding || binding.using) {
        return;
    }

    let declStmt = enclosingStatement(call),
        block = declStmt.parent && ts.isBlock(declStmt.parent) ? declStmt.parent : undefined,
        body = bodyOf(env.fn.node);

    if (!block || !body) {
        return;
    }

    let outcome = handleOutcome(env, acq, binding.sym, declStmt, block, body);

    if (outcome === 'leak') {
        let fixes = [usingFix(env, call), tryFinallyFix(env, acq, binding.sym, declStmt, block, call)]
            .filter((fix) => fix !== undefined);

        out.push(
            leakDiagnostic(
                call,
                acq,
                'no release, transfer, or `using` on every path',
                fixes.length > 0 ? fixes : undefined,
            ),
        );
    }
    else if (outcome === 'degrade') {
        env.logDegrade(`${acq.label} at ${env.fn.fileName}:${call.getStart()} flows to an opaque sink`);

        out.push({
            channel: 'resources',
            location: locationOf(call, call.getSourceFile()),
            message: `\`${acq.label}\` resource becomes untrackable — it flows to an opaque sink and release cannot be verified`,
            related: [],
        });
    }
};

// A constructor also carries its class's field/`this`-stored obligations.
const diagnoseClassFields = (env: Env, out: Diagnostic[]): void => {
    if (!ts.isConstructorDeclaration(env.fn.node)) {
        return;
    }

    let cls = env.fn.node.parent;

    if (!ts.isClassLike(cls)) {
        return;
    }

    for (let stored of classFieldAcquires(env, cls, bodyOf(env.fn.node))) {
        if (classDischargesField(cls, stored.field, stored.acq)) {
            continue;
        }

        out.push({
            channel: 'resources',
            location: locationOf(stored.node, stored.node.getSourceFile()),
            message: `\`${stored.acq.label}\` stored on \`this.${stored.field}\` can leak — class \`${className(cls)}\` has no release method that discharges it`,
            related: [],
        });
    }
};


export { acquireAt, diagnoseAcquire, diagnoseClassFields };
