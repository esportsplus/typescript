import * as ts from '../adapter';

import { unwrap } from '../kernel/ast';
import { isFunctionLike, locationOf } from '../kernel/ids';
import { calleeDisplay } from './diagnostics';
import type { CallLike, Env } from './env';
import { callEscape } from './escape';
import { bottom, type ExceptionsValue, isEmpty, join, ORIGIN_CAP, render } from './value';

import type { Diagnostic, DiagnosticFix, DiagnosticRelated, FunctionLike, SourceLocation } from '../kernel/types';


// How a handler discards the error: no statements, only logger calls, or a final return of an empty value.
type Shape =
    | { readonly kind: 'empty' }
    | { readonly kind: 'log' }
    | { readonly kind: 'return'; readonly value: string };

// A guarded call (or chained callback) that the channel knows can throw.
type Site = {
    readonly from: string | undefined;
    readonly node: ts.Node;
    readonly value: ExceptionsValue;
};


const CHAIN_METHODS = new Set(['catch', 'finally', 'then']);

// The receiver of a logger method call: `console`, `log`, `logger`, `this.logger`, `appLogger`, …
const LOGGER = /^(console|log|logger)$|Logger$/;

const REMEDY = ' — handle or rethrow it, or name the error `_…` to ignore it on purpose';


function checkCatch(env: Env, cc: ts.CatchClause, out: Diagnostic[]): void {
    if (isIgnored(cc.variableDeclaration?.name)) {
        return;
    }

    let shape = statementsShape(cc.block.statements),
        tryStatement = cc.parent;

    if (!shape || !ts.isTryStatement(tryStatement)) {
        return;
    }

    let sites = guardedCalls(env, tryStatement.tryBlock);

    if (sites.length === 0) {
        return;
    }

    let diagnostic: Diagnostic = {
            channel: 'exceptions',
            location: keywordLocation(cc),
            message: verb(shape, 'Catch', swallowed(sites)) + REMEDY,
            related: related(sites),
        },
        fix = shape.kind === 'log' ? rethrowFix(cc) : undefined;

    out.push(fix ? { ...diagnostic, fixes: [fix] } : diagnostic);
}

function checkHandler(env: Env, call: ts.CallExpression, out: Diagnostic[]): void {
    let handler = rejectionHandler(call);

    if (!handler || !ts.isPropertyAccessExpression(call.expression)) {
        return;
    }

    let receiver = call.expression.expression,
        shape = handlerShape(env, call, handler);

    if (!shape) {
        return;
    }

    let sites = guardedLinks(env, receiver);

    if (sites.length === 0 || !isThenable(env, receiver)) {
        return;
    }

    out.push({
        channel: 'exceptions',
        location: locationOf(handler, handler.getSourceFile()),
        message: verb(shape, 'Rejection handler', swallowed(sites)) + REMEDY,
        related: related(sites),
    });
}

// The text of a value that carries nothing of the failure: `undefined`, `null`, `false`, `''`, `[]`, `{}`.
function emptyValue(expr: ts.Expression | undefined): string | undefined {
    if (!expr) {
        return 'undefined';
    }

    let e = unwrap(expr, { assertions: true });

    if (
        (ts.isIdentifier(e) && e.text === 'undefined') ||
        e.kind === ts.SyntaxKind.NullKeyword ||
        e.kind === ts.SyntaxKind.FalseKeyword ||
        (ts.isVoidExpression(e) && ts.isNumericLiteral(e.expression)) ||
        ((ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) && e.text === '') ||
        (ts.isArrayLiteralExpression(e) && e.elements.length === 0) ||
        (ts.isObjectLiteralExpression(e) && e.properties.length === 0)
    ) {
        return e.getText(e.getSourceFile());
    }

    return undefined;
}

// A function used as a rejection handler. A `_`-named first parameter is a deliberate ignore.
function functionShape(fn: FunctionLike): Shape | undefined {
    let param = fn.parameters[0];

    if (param && isIgnored(param.name)) {
        return undefined;
    }

    let body = fn.body;

    if (!body) {
        return undefined;
    }

    if (ts.isBlock(body)) {
        return statementsShape(body.statements);
    }

    let value = emptyValue(body);

    if (value !== undefined) {
        return { kind: 'return', value };
    }

    return isLogCall(body) ?{ kind: 'log' } : undefined;
}

// Every guarded call site that can throw. A nested try with a catch owns its own body; that catch is
// still part of the guarded region.
function guardedCalls(env: Env, block: ts.Block): Site[] {
    let sites: Site[] = [],
        visit = (n: ts.Node): void => {
            if (isFunctionLike(n)) {
                return;
            }

            if (ts.isTryStatement(n) && n.catchClause) {
                visit(n.catchClause);

                if (n.finallyBlock) {
                    visit(n.finallyBlock);
                }

                return;
            }

            if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
                pushCall(env, n, sites);
            }

            ts.forEachChild(n, visit);
        };

    ts.forEachChild(block, visit);

    return sites;
}

// What can reject the promise a handler is attached to: the callbacks of earlier links and the call that
// seeded the chain. An earlier rejection handler already settles everything before it.
function guardedLinks(env: Env, receiver: ts.Expression): Site[] {
    let sites: Site[] = [],
        cur = unwrap(receiver, { assertions: true });

    while (ts.isCallExpression(cur) && ts.isPropertyAccessExpression(cur.expression) && CHAIN_METHODS.has(cur.expression.name.text)) {
        for (let infos of env.resolveCall(cur).functionArgs.values()) {
            for (let info of infos) {
                let value = env.summaryOf(info).value;

                if (!isEmpty(value)) {
                    sites.push({ from: info.name, node: info.node, value });
                }
            }
        }

        if (rejectionHandler(cur)) {
            return sites;
        }

        cur = unwrap(cur.expression.expression, { assertions: true });
    }

    if (ts.isCallExpression(cur) || ts.isNewExpression(cur)) {
        pushCall(env, cur, sites);
    }

    return sites;
}

// `.catch(handler)` or `.then(onFulfilled, handler)`: the shape of the handler, when it discards the error.
function handlerShape(env: Env, call: ts.CallExpression, handler: ts.Expression): Shape | undefined {
    let infos = env.resolveCall(call).functionArgs.get(call.arguments.indexOf(handler)) ?? [];

    if (infos.length === 1) {
        return functionShape(infos[0].node);
    }

    let h = unwrap(handler, { assertions: true });

    if (isLogger(h)) {
        return { kind: 'log' };
    }

    let name = ts.isIdentifier(h) ? h.text : ts.isPropertyAccessExpression(h) ? h.name.text : undefined;

    return infos.length === 0 && name === 'noop' ? { kind: 'empty' } : undefined;
}

function isIgnored(name: ts.BindingName | undefined): boolean {
    return name !== undefined && ts.isIdentifier(name) && name.text.startsWith('_');
}

function isLogCall(expr: ts.Expression): boolean {
    let e = unwrap(expr, { awaits: true });

    return ts.isCallExpression(e) && isLogger(e.expression);
}

// A method reached through a logger-named receiver (`console.error`, `this.logger.warn`).
function isLogger(callee: ts.Expression): boolean {
    if (!ts.isPropertyAccessExpression(callee)) {
        return false;
    }

    let receiver = callee.expression,
        name = ts.isIdentifier(receiver)
            ? receiver.text
            : ts.isPropertyAccessExpression(receiver)
              ? receiver.name.text
              : undefined;

    return name !== undefined && LOGGER.test(name);
}

function isThenable(env: Env, expr: ts.Expression): boolean {
    let type = env.typeAt(expr);

    return type !== undefined && env.checker.getPropertyOfType(type, 'then') !== undefined;
}

function keywordLocation(cc: ts.CatchClause): SourceLocation {
    let location = locationOf(cc, cc.getSourceFile());

    return { ...location, end: location.pos + 'catch'.length };
}

function pushCall(env: Env, call: CallLike, sites: Site[]): void {
    let value = callEscape(env, call);

    if (!isEmpty(value)) {
        sites.push({ from: calleeDisplay(env.resolveCall(call), call), node: call, value });
    }
}

function rejectionHandler(call: ts.CallExpression): ts.Expression | undefined {
    if (!ts.isPropertyAccessExpression(call.expression)) {
        return undefined;
    }

    let member = call.expression.name.text;

    if (member === 'catch') {
        return call.arguments[0];
    }

    return member === 'then' ? call.arguments[1] : undefined;
}

function related(sites: ReadonlyArray<Site>): DiagnosticRelated[] {
    return sites.slice(0, ORIGIN_CAP).map((site) => ({
        location: locationOf(site.node, site.node.getSourceFile()),
        message: `may throw ${render(site.value)}${site.from ? ` (from ${site.from})` : ''}`,
    }));
}

// Log-only catch with a named binding: rethrowing after the last log keeps the logging and the failure.
function rethrowFix(cc: ts.CatchClause): DiagnosticFix | undefined {
    let name = cc.variableDeclaration?.name,
        last = cc.block.statements.at(-1);

    if (!name || !ts.isIdentifier(name) || !last) {
        return undefined;
    }

    let sf = cc.getSourceFile(),
        start = last.getStart(sf),
        indent = sf.text.slice(sf.text.lastIndexOf('\n', start - 1) + 1, start),
        newText = indent.trim() === '' ? `\n${indent}throw ${name.text};` : ` throw ${name.text};`;

    return {
        edits: [{ end: last.getEnd(), fileName: sf.fileName, newText, pos: last.getEnd() }],
        title: 'Rethrow the caught error after logging',
    };
}

function statementsShape(statements: ReadonlyArray<ts.Statement>): Shape | undefined {
    let body = statements.filter((s) => !ts.isEmptyStatement(s)),
        last = body.at(-1),
        value: string | undefined;

    if (last && ts.isReturnStatement(last)) {
        value = emptyValue(last.expression);

        if (value === undefined) {
            return undefined;
        }

        body = body.slice(0, -1);
    }

    if (!body.every((s) => ts.isExpressionStatement(s) && isLogCall(s.expression))) {
        return undefined;
    }

    if (value !== undefined) {
        return { kind: 'return', value };
    }

    return body.length === 0 ? { kind: 'empty' } : { kind: 'log' };
}

function swallowed(sites: ReadonlyArray<Site>): ExceptionsValue {
    let value = bottom();

    for (let site of sites) {
        value = join(value, site.value);
    }

    return value;
}

function verb(shape: Shape, subject: string, value: ExceptionsValue): string {
    let types = render(value);

    if (shape.kind === 'empty') {
        return `Empty ${subject.toLowerCase()} swallows ${types}`;
    }

    if (shape.kind === 'log') {
        return `${subject} only logs ${types} and drops it`;
    }

    return `${subject} turns ${types} into \`${shape.value}\``;
}


// Flag handlers that turn a known failure into silence: a `catch` or promise rejection handler that is
// empty, only logs, or returns an empty value, around a call the channel knows can throw.
const checkSwallow = (env: Env, node: ts.Node, out: Diagnostic[]): void => {
    let visit = (n: ts.Node): void => {
        if (isFunctionLike(n)) {
            return;
        }

        if (ts.isCatchClause(n)) {
            checkCatch(env, n, out);
        }
        else if (ts.isCallExpression(n)) {
            checkHandler(env, n, out);
        }

        ts.forEachChild(n, visit);
    };

    ts.forEachChild(node, visit);
};


export { checkSwallow };
