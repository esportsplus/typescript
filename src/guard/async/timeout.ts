import { constituents, isAwaited, unwrap } from '../kernel/ast';
import { isFunctionLike, locationOf } from '../kernel/ids';
import { calleeText, optionFix } from './calls';
import { heldSignalNames, isAbortSignalType } from './signal';

import * as ts from '../adapter';

import type { CalleeResolution, Diagnostic, DiagnosticFix, FunctionLike, OverlayLookup } from '../kernel/types';
import type { HeldSignals } from './signal';


// An overlay leaf that waits on a peer: `deadline` names the option keys that bound it
// (`signal`, `timeout`, …) and, `#`-prefixed, methods on its returned handle that do
// (`#setTimeout`); `options` is the argument index of its options bag, when it has a fixed one.
type Deadline = {
    keys: ReadonlyArray<string>;
    methods: ReadonlyArray<string>;
    options: number | undefined;
};

type TimeoutEnv = {
    readonly checker: ts.TypeChecker;
    readonly fn: FunctionLike;
    readonly held: HeldSignals;
    readonly resolveCall: (call: ts.CallExpression | ts.NewExpression) => CalleeResolution;
};


// What `AbortSignal.timeout(ms)` inserts when a leaf takes its deadline as a `signal` option.
const TIMEOUT_SIGNAL = 'signal: AbortSignal.timeout(30_000)';


// Any argument bounds the call: an options literal naming a deadline key (or spreading one in),
// a signal, or an opaque value whose type could carry a deadline key (a `RequestInit`, a
// `Request`, an untyped bag).
function argumentsBound(checker: ts.TypeChecker, call: ts.CallExpression | ts.NewExpression, keys: ReadonlyArray<string>): boolean {
    let args = call.arguments ?? [];

    for (let i = 0, n = args.length; i < n; i++) {
        let arg = unwrap(args[i], { assertions: true });

        if (ts.isObjectLiteralExpression(arg)) {
            if (literalBound(arg, keys)) {
                return true;
            }

            continue;
        }

        if (isFunctionLike(arg) || ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg) || ts.isNumericLiteral(arg) || ts.isTemplateExpression(arg)) {
            continue;
        }

        if (typeBound(checker, checker.getTypeAtLocation(arg), keys)) {
            return true;
        }
    }

    return false;
}

function deadlineOf(lookup: OverlayLookup | undefined): Deadline | undefined {
    let entry = lookup?.entry;

    if (typeof entry !== 'object' || entry === null || !('deadline' in entry) || !Array.isArray(entry.deadline)) {
        return undefined;
    }

    let keys: string[] = [],
        methods: string[] = [];

    for (let value of entry.deadline) {
        if (typeof value !== 'string') {
            continue;
        }

        if (value.startsWith('#')) {
            methods.push(value.slice(1));
        }
        else {
            keys.push(value);
        }
    }

    return { keys, methods, options: 'options' in entry && typeof entry.options === 'number' ? entry.options : undefined };
}

// A `node:` overlay key is a bare export name (`request`, `get`, `connect`) that a third-party
// symbol can share; the entry only models the callee when Node declares it.
function declaredByNode(checker: ts.TypeChecker, call: ts.CallExpression | ts.NewExpression): boolean {
    let callee = call.expression,
        name = ts.isPropertyAccessExpression(callee) ? callee.name : callee,
        symbol = checker.getSymbolAtLocation(name);

    if (symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0) {
        symbol = checker.getAliasedSymbol(symbol);
    }

    if (!symbol) {
        return false;
    }

    for (let decl of ts.symbolDeclarations(symbol)) {
        let file = decl.getSourceFile().fileName.replace(/\\/g, '/');

        if (file.includes('/@types/node/') || file.includes('/node_modules/node/')) {
            return true;
        }
    }

    return false;
}

// An executor that can settle on a timer, or that bounds the handle through one of its deadline
// methods, is bounded. Nested callbacks count: `req.on('socket', (s) => s.setTimeout(ms))`.
function executorBound(fn: FunctionLike, methods: ReadonlyArray<string>): boolean {
    let found = false,
        visit = (n: ts.Node): void => {
            if (found) {
                return;
            }

            if (ts.isCallExpression(n)) {
                let callee = n.expression;

                if (ts.isIdentifier(callee) && callee.text === 'setTimeout') {
                    found = true;
                    return;
                }

                if (
                    ts.isPropertyAccessExpression(callee) &&
                    (callee.name.text === 'timeout' || methods.includes(callee.name.text))
                ) {
                    found = true;
                    return;
                }
            }

            ts.forEachChild(n, visit);
        };

    ts.forEachChild(fn, visit);

    return found;
}

// `new Promise((resolve, reject) => …)`: whoever awaits the promise waits on what the executor
// starts.
function isExecutor(fn: FunctionLike): boolean {
    let parent = fn.parent;

    return (
        (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) &&
        parent !== undefined &&
        ts.isNewExpression(parent) &&
        ts.isIdentifier(parent.expression) &&
        parent.expression.text === 'Promise' &&
        parent.arguments?.[0] === fn
    );
}

function literalBound(literal: ts.ObjectLiteralExpression, keys: ReadonlyArray<string>): boolean {
    for (let prop of literal.properties) {
        if (ts.isSpreadAssignment(prop)) {
            return true;
        }

        let name = prop.name;

        if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) && keys.includes(name.text)) {
            return true;
        }
    }

    return false;
}

// The caller owns the deadline when this function, or one it is nested in, takes a signal or an
// options bag that carries one.
function receivesSignal(checker: ts.TypeChecker, fn: FunctionLike): boolean {
    for (let node: ts.Node | undefined = fn; node; node = node.parent) {
        if (!isFunctionLike(node)) {
            continue;
        }

        if (node !== fn && heldSignalNames(checker, node as FunctionLike).size > 0) {
            return true;
        }

        let params = (node as { parameters?: ReadonlyArray<ts.ParameterDeclaration> }).parameters ?? [];

        for (let i = 0, n = params.length; i < n; i++) {
            let name = params[i].name;

            if (ts.isIdentifier(name) && typeBound(checker, checker.getTypeAtLocation(name), ['signal'])) {
                return true;
            }
        }
    }

    return false;
}

// `{ signal: AbortSignal.timeout(…) }` is only a safe generic edit where the leaf takes its deadline
// as a `signal` in an options bag at a fixed position: the call either ends there or passes a
// literal there.
function timeoutFix(call: ts.CallExpression | ts.NewExpression, deadline: Deadline): ReadonlyArray<DiagnosticFix> | undefined {
    let args = call.arguments ?? [],
        at = deadline.options;

    if (at === undefined || !deadline.keys.includes('signal')) {
        return undefined;
    }

    if (args.length !== at && !(args.length === at + 1 && ts.isObjectLiteralExpression(args[at]))) {
        return undefined;
    }

    return [optionFix(call, TIMEOUT_SIGNAL, 'Add a timeout with `AbortSignal.timeout`')];
}

function typeBound(checker: ts.TypeChecker, type: ts.Type | undefined, keys: ReadonlyArray<string>): boolean {
    if (!type || (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0 || isAbortSignalType(type)) {
        return true;
    }

    for (let part of constituents(type)) {
        for (let i = 0, n = keys.length; i < n; i++) {
            if (checker.getPropertyOfType(part, keys[i])) {
                return true;
            }
        }
    }

    return false;
}


// An awaited network/IPC leaf with no deadline: no signal or timeout among its arguments and no
// signal anywhere in reach. A function holding a signal is left to the dropped-signal check.
const checkTimeout = (env: TimeoutEnv, call: ts.CallExpression | ts.NewExpression, out: Diagnostic[]): void => {
    let lookup = env.resolveCall(call).overlay,
        deadline = deadlineOf(lookup);

    if (!lookup || !deadline || env.held.size > 0) {
        return;
    }

    let awaited = ts.isCallExpression(call) && isAwaited(call),
        executor = !awaited && isExecutor(env.fn);

    if (
        (!awaited && !executor) ||
        argumentsBound(env.checker, call, deadline.keys) ||
        (executor && executorBound(env.fn, deadline.methods)) ||
        receivesSignal(env.checker, env.fn) ||
        (lookup.pkg.startsWith('node:') && !declaredByNode(env.checker, call))
    ) {
        return;
    }

    let name = calleeText(call);

    out.push({
        channel: 'async',
        fixes: timeoutFix(call, deadline),
        location: locationOf(call, call.getSourceFile()),
        message: awaited
            ? `\`${name}()\` is awaited with no timeout or AbortSignal — an unresponsive peer can hang it forever`
            : `\`${name}()\` runs in a promise executor with no timeout or AbortSignal — an unresponsive peer can leave the promise pending forever`,
        related: []
    });
};


export { checkTimeout };
