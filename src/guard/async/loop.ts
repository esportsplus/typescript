import { isFunctionLike } from '../kernel/ids';

import * as ts from '../adapter';

import type { Diagnostic, DiagnosticFix, SourceLocation } from '../kernel/types';
import type { HeldSignals } from './signal';


type Loop = ts.DoStatement | ts.ForInStatement | ts.ForOfStatement | ts.ForStatement | ts.WhileStatement;


// Names whose mention inside a loop counts as observing an abort: reading `aborted`, calling
// `throwIfAborted`, or forwarding some `signal` (`{ signal }`, `controller.signal`).
const OBSERVERS = ['aborted', 'signal', 'throwIfAborted'];


// Locals derived from a held signal (`const s = signal`, `AbortSignal.any([signal, …])`) observe
// it too.
function aliasesOf(body: ts.Node, held: HeldSignals): Set<string> {
    let names = new Set<string>([...held.keys(), ...OBSERVERS]),
        visit = (n: ts.Node): void => {
            if (
                ts.isVariableDeclaration(n) &&
                ts.isIdentifier(n.name) &&
                n.initializer &&
                mentions(n.initializer, names)
            ) {
                names.add(n.name.text);
            }

            ts.forEachChild(n, visit);
        };

    ts.forEachChild(body, visit);

    return names;
}

// Nested functions are their own graph nodes: an `await` inside a callback does not suspend this
// loop.
function awaits(loop: Loop): boolean {
    if (ts.isForOfStatement(loop) && loop.awaitModifier) {
        return true;
    }

    let found = false,
        visit = (n: ts.Node): void => {
            if (found || isFunctionLike(n)) {
                return;
            }

            if (ts.isAwaitExpression(n)) {
                found = true;
                return;
            }

            ts.forEachChild(n, visit);
        };

    ts.forEachChild(loop, visit);

    return found;
}

// Insert `signal.throwIfAborted();` ahead of the body's first statement, at its indentation.
function checkFix(loop: Loop, held: HeldSignals): ReadonlyArray<DiagnosticFix> | undefined {
    let body = loop.statement,
        first: [string, boolean] | undefined = held.entries().next().value;

    if (!first || !ts.isBlock(body) || body.statements.length === 0) {
        return undefined;
    }

    let sf = loop.getSourceFile(),
        at = body.statements[0].getStart(sf),
        line = sf.text.lastIndexOf('\n', at - 1) + 1,
        indent = sf.text.slice(line, at),
        check = `${first[0]}${first[1] ? '?.' : '.'}throwIfAborted();`,
        newline = sf.text[line - 2] === '\r' ? '\r\n' : '\n';

    return [{
        edits: [{ end: at, fileName: sf.fileName, newText: /^[ \t]*$/.test(indent) ? `${check}${newline}${indent}` : `${check} `, pos: at }],
        title: 'Check the AbortSignal each iteration'
    }];
}

// The loop's header (`for (…)`, `while (…)`, `do`), so the finding does not underline its body.
function headerOf(loop: Loop): SourceLocation {
    let sf = loop.getSourceFile(),
        pos = loop.getStart(sf),
        end = ts.isDoStatement(loop) ? pos + 2 : loop.statement.getStart(sf),
        { character, line } = sf.getLineAndCharacterOfPosition(pos);

    while (end > pos && /\s/.test(sf.text[end - 1])) {
        end--;
    }

    return { column: character + 1, end, fileName: sf.fileName, line: line + 1, pos };
}

function isLoop(node: ts.Node): node is Loop {
    return (
        ts.isDoStatement(node) ||
        ts.isForInStatement(node) ||
        ts.isForOfStatement(node) ||
        ts.isForStatement(node) ||
        ts.isWhileStatement(node)
    );
}

function kindOf(loop: Loop): string {
    if (ts.isForOfStatement(loop)) {
        return loop.awaitModifier ? 'for await…of' : 'for…of';
    }

    if (ts.isForInStatement(loop)) {
        return 'for…in';
    }

    if (ts.isWhileStatement(loop)) {
        return 'while';
    }

    if (ts.isDoStatement(loop)) {
        return 'do…while';
    }

    return 'for';
}


// In a function holding an AbortSignal, a loop that awaits but never observes the signal keeps
// iterating after an abort. The outermost such loop is reported once; a loop already carrying a
// dropped-signal finding is left to that finding's fix.
const checkLoops = (body: ts.Node, held: HeldSignals, reported: ReadonlyArray<Diagnostic>, out: Diagnostic[]): void => {
    if (held.size === 0) {
        return;
    }

    let names = aliasesOf(body, held),
        visit = (n: ts.Node): void => {
            if (isFunctionLike(n)) {
                return;
            }

            if (isLoop(n) && awaits(n) && !mentions(n, names)) {
                let pos = n.getStart(n.getSourceFile()),
                    end = n.getEnd();

                if (!reported.some((d) => d.location.pos >= pos && d.location.end <= end)) {
                    out.push({
                        channel: 'async',
                        fixes: checkFix(n, held),
                        location: headerOf(n),
                        message: `\`${kindOf(n)}\` loop awaits without checking the AbortSignal this function holds — an abort cannot stop it between iterations`,
                        related: []
                    });
                }

                return;
            }

            ts.forEachChild(n, visit);
        };

    ts.forEachChild(body, visit);
};

// Nested functions count here: `new Promise((r) => signal.addEventListener('abort', r))` inside
// the loop observes the abort.
const mentions = (node: ts.Node, names: Pick<ReadonlySet<string>, 'has'>): boolean => {
    let found = false,
        visit = (n: ts.Node): void => {
            if (found) {
                return;
            }

            if (ts.isIdentifier(n) && names.has(n.text)) {
                found = true;
                return;
            }

            ts.forEachChild(n, visit);
        };

    visit(node);

    return found;
};


export { checkLoops, mentions };
