import * as ts from '../adapter';

import { bindingDeclOf, type CallLike, isUsingList } from './ast';
import { type Acquire, type Env, hasDispose } from './env';

import type { DiagnosticFix } from '../kernel/types';


// Replace `const`/`let` with `using` for a sync-Disposable acquire; the source-text check guards
// against a flag/source mismatch.
const usingFix = (env: Env, call: CallLike): DiagnosticFix | undefined => {
    if (!hasDispose(env, call, false)) {
        return undefined;
    }

    let list = bindingDeclOf(call)?.parent;

    if (!list || !ts.isVariableDeclarationList(list) || isUsingList(list)) {
        return undefined;
    }

    let sf = call.getSourceFile(),
        start = list.getStart(sf),
        keyword =
            (list.flags & ts.NodeFlags.Let) !== 0
                ? 'let'
                : (list.flags & ts.NodeFlags.Const) !== 0
                  ? 'const'
                  : undefined;

    if (!keyword || sf.text.slice(start, start + keyword.length) !== keyword) {
        return undefined;
    }

    return {
        edits: [{ end: start + keyword.length, fileName: sf.fileName, newText: 'using', pos: start }],
        title: 'Convert to `using`',
    };
};


// Unknown/async release yields no text (no fix).
function releaseText(env: Env, acq: Acquire, name: string, call: CallLike): string | undefined {
    if (acq.releasedBy) {
        return acq.releasedBy.startsWith('#')
            ? `${name}.${acq.releasedBy.slice(1)}()`
            : `${acq.releasedBy}(${name})`;
    }

    return hasDispose(env, call, false) ? `${name}[Symbol.dispose]()` : undefined;
}

function lineStartOf(text: string, pos: number): number {
    let start = pos;

    while (start > 0 && text[start - 1] !== '\n') {
        start -= 1;
    }

    return start;
}


// Wrap the statements after the acquire (to the end of its block) in try/finally with the
// synthesized release, indented to match the acquire.
const tryFinallyFix = (
    env: Env,
    acq: Acquire,
    sym: ts.Symbol,
    declStmt: ts.Node,
    block: ts.Block,
    call: CallLike,
): DiagnosticFix | undefined => {
    let release = releaseText(env, acq, sym.name, call);

    if (!release) {
        return undefined;
    }

    let stmts = block.statements,
        idx = stmts.findIndex((s) => s === declStmt);

    if (idx < 0 || idx + 1 >= stmts.length) {
        return undefined;
    }

    let sf = call.getSourceFile(),
        text = sf.text,
        declStart = declStmt.getStart(sf),
        lineStart = lineStartOf(text, stmts[idx + 1]!.getStart(sf)),
        base = text.slice(lineStartOf(text, declStart), declStart),
        unit = '    ',
        regionEnd = stmts[stmts.length - 1]!.getEnd(),
        region = text
            .slice(lineStart, regionEnd)
            .split('\n')
            .map((line) => (line.length > 0 ? unit + line : line))
            .join('\n'),
        replacement = `${base}try {\n${region}\n${base}}\n${base}finally {\n${base}${unit}${release};\n${base}}`;

    return {
        edits: [{ end: regionEnd, fileName: sf.fileName, newText: replacement, pos: lineStart }],
        title: 'Wrap in try/finally',
    };
};


export { tryFinallyFix, usingFix };
