import * as ts from '../adapter';

import type { FunctionInfo, FunctionLike, SourceLocation } from './types';


const FUNCTION_LIKE_KINDS = new Set<ts.SyntaxKind>([
    ts.SyntaxKind.FunctionDeclaration,
    ts.SyntaxKind.FunctionExpression,
    ts.SyntaxKind.ArrowFunction,
    ts.SyntaxKind.MethodDeclaration,
    ts.SyntaxKind.GetAccessor,
    ts.SyntaxKind.SetAccessor,
    ts.SyntaxKind.Constructor,
]);


// Narrow any node to the FunctionLike union the kernel treats as a graph node.
const isFunctionLike = (node: ts.Node): node is FunctionLike => {
    return FUNCTION_LIKE_KINDS.has(node.kind);
};


// Best-effort display name for a function-like node.
function functionName(node: FunctionLike): string {
    if (ts.isConstructorDeclaration(node)) {
        let cls = node.parent as { name?: ts.Identifier },
            clsName =
                ts.isClassLike(node.parent) && cls.name
                    ? cls.name.text
                    : '<anonymous>';
        return `${clsName}.constructor`;
    }

    let named = node as { name?: ts.Node };
    if (named.name && ts.isIdentifier(named.name)) {
        return named.name.text;
    }

    if (
        (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) &&
        ts.isVariableDeclaration(node.parent) &&
        ts.isIdentifier(node.parent.name)
    ) {
        return node.parent.name.text;
    }

    if (
        (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) &&
        ts.isPropertyAssignment(node.parent) &&
        ts.isIdentifier(node.parent.name)
    ) {
        return node.parent.name.text;
    }

    return '<anonymous>';
}

// Stable per-run identity: file path + node start. Two runs over the same tree
// produce the same id, and no two nodes in a file share a start position.
function functionId(
    node: FunctionLike,
    sourceFile: ts.SourceFile,
): string {
    return `${sourceFile.fileName}:${node.getStart(sourceFile)}`;
}


const makeFunctionInfo = (
    node: FunctionLike,
    sourceFile: ts.SourceFile,
): FunctionInfo => {
    return {
        fileName: sourceFile.fileName,
        id: functionId(node, sourceFile),
        name: functionName(node),
        node,
        sourceFile,
    };
};

const locationOf = (
    node: ts.Node,
    sourceFile: ts.SourceFile,
): SourceLocation => {
    let start = node.getStart(sourceFile),
        { line, character } = sourceFile.getLineAndCharacterOfPosition(start);
    return {
        column: character + 1,
        end: node.getEnd(),
        fileName: sourceFile.fileName,
        line: line + 1,
        pos: start,
    };
};


export { isFunctionLike, locationOf, makeFunctionInfo };
