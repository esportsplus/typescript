import * as ts from '../adapter';

import type { DiagnosticFix } from '../kernel/types';


// Promise combinators that move ownership onto their result (the chain top).
const CHAIN_METHODS = new Set(['catch', 'finally', 'then']);


// Descend a `.then/.catch/.finally` chain to the call that seeded it, so a dropped chain is named
// after its promise source rather than the combinator.
function chainRoot(call: ts.CallExpression | ts.NewExpression): ts.CallExpression | ts.NewExpression {
    let cur: ts.CallExpression | ts.NewExpression = call;

    while (ts.isPropertyAccessExpression(cur.expression) && CHAIN_METHODS.has(cur.expression.name.text)) {
        let receiver = cur.expression.expression;

        if (!ts.isCallExpression(receiver) && !ts.isNewExpression(receiver)) {
            break;
        }

        cur = receiver;
    }

    return cur;
}


const calleeText = (node: ts.CallExpression | ts.NewExpression): string => {
    let callee = chainRoot(node).expression;

    if (ts.isIdentifier(callee)) {
        return callee.text;
    }

    if (ts.isPropertyAccessExpression(callee)) {
        return callee.name.text;
    }

    return callee.getText(callee.getSourceFile());
};

// Add `prop` to the call's trailing options object literal, or append a new options object when
// the call ends where the options bag would go. Callers decide that the position is the bag's.
const optionFix = (call: ts.CallExpression | ts.NewExpression, prop: string, title: string): DiagnosticFix => {
    let args = call.arguments ?? [],
        last = args.length > 0 ? args[args.length - 1] : undefined,
        sf = call.getSourceFile();

    if (last && ts.isObjectLiteralExpression(last)) {
        let at = last.getStart(sf) + 1;

        return {
            edits: [{ end: at, fileName: sf.fileName, newText: last.properties.length > 0 ? ` ${prop},` : ` ${prop} `, pos: at }],
            title
        };
    }

    let close = call.getEnd() - 1;

    return {
        edits: [{ end: close, fileName: sf.fileName, newText: args.length > 0 ? `, { ${prop} }` : `{ ${prop} }`, pos: close }],
        title
    };
};


export { calleeText, CHAIN_METHODS, optionFix };
