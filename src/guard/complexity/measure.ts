import { getEntrySourceFiles } from '../adapter';
import { isFunctionLike, locationOf, makeFunctionInfo } from '../kernel/ids';

import * as ts from '../adapter';

import type { FunctionLike, SourceLocation } from '../kernel/types';


type Frame = {
    measure: Measure;
    method: boolean;
    recursion: string | undefined;
};

type Measure = {
    cognitive: number;
    cyclomatic: number;
    name: string;
    node: FunctionLike;
    sourceFile: ts.SourceFile;
};


const LOGICAL = new Set<ts.SyntaxKind>([
    ts.SyntaxKind.AmpersandAmpersandToken,
    ts.SyntaxKind.BarBarToken,
    ts.SyntaxKind.QuestionQuestionToken,
]);

const LOGICAL_ASSIGNMENT = new Set<ts.SyntaxKind>([
    ts.SyntaxKind.AmpersandAmpersandEqualsToken,
    ts.SyntaxKind.BarBarEqualsToken,
    ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

const LOOPS = new Set<ts.SyntaxKind>([
    ts.SyntaxKind.DoStatement,
    ts.SyntaxKind.ForInStatement,
    ts.SyntaxKind.ForOfStatement,
    ts.SyntaxKind.ForStatement,
    ts.SyntaxKind.WhileStatement,
]);


// The function's name when present, else its first line: a squiggle over a whole body is noise
function anchorOf(node: FunctionLike, sf: ts.SourceFile): SourceLocation {
    let name = (node as { name?: ts.Node }).name;

    if (name) {
        return locationOf(name, sf);
    }

    let location = locationOf(node, sf),
        newline = sf.text.indexOf('\n', location.pos);

    return { ...location, end: newline === -1 ? location.end : Math.min(location.end, newline) };
}

function bump(frame: Frame | undefined, cognitive: number, cyclomatic: number): void {
    if (!frame) {
        return;
    }

    frame.measure.cognitive += cognitive;
    frame.measure.cyclomatic += cyclomatic;
}

// Only the outermost logical expression of a chain counts its runs
function isChainRoot(node: ts.BinaryExpression): boolean {
    let parent = node.parent;

    while (parent && ts.isParenthesizedExpression(parent)) {
        parent = parent.parent;
    }

    return !parent || !isLogical(parent);
}

function isLogical(node: ts.Node): node is ts.BinaryExpression {
    return ts.isBinaryExpression(node) && LOGICAL.has(node.operatorToken.kind);
}

function isRecursive(call: ts.CallExpression, frame: Frame): boolean {
    let callee = call.expression;

    if (frame.recursion === undefined) {
        return false;
    }

    if (frame.method) {
        return ts.isPropertyAccessExpression(callee)
            && callee.expression.kind === ts.SyntaxKind.ThisKeyword
            && ts.isIdentifier(callee.name)
            && callee.name.text === frame.recursion;
    }

    return ts.isIdentifier(callee) && callee.text === frame.recursion;
}

// Every function in the project's own files, each with its own cognitive and cyclomatic score
function measure(program: ts.Program): Measure[] {
    let files = getEntrySourceFiles(program),
        out: Measure[] = [];

    for (let i = 0, n = files.length; i < n; i++) {
        out.push(...measureFile(files[i]!));
    }

    return out;
}

function measureFile(sf: ts.SourceFile): Measure[] {
    let out: Measure[] = [];

    function children(node: ts.Node, nesting: number, frame: Frame | undefined): void {
        ts.forEachChild(node, (child) => {
            visit(child, nesting, frame);
        });
    }

    // A nested function starts one level below the structure it sits in; its increments are its own
    function enter(node: FunctionLike, nesting: number, parent: Frame | undefined): void {
        let name = makeFunctionInfo(node, sf).name,
            frame: Frame = {
                measure: { cognitive: 0, cyclomatic: 1, name, node, sourceFile: sf },
                method: ts.isMethodDeclaration(node),
                recursion: name === '<anonymous>' || ts.isConstructorDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)
                    ? undefined
                    : name,
            };

        out.push(frame.measure);
        children(node, parent ? nesting + 1 : 0, frame);
    }

    function visit(node: ts.Node, nesting: number, frame: Frame | undefined): void {
        if (isFunctionLike(node)) {
            enter(node, nesting, frame);
            return;
        }

        if (LOOPS.has(node.kind)) {
            let body = (node as ts.IterationStatementBase).statement;

            bump(frame, 1 + nesting, 1);
            ts.forEachChild(node, (child) => {
                visit(child, child === body ? nesting + 1 : nesting, frame);
            });

            return;
        }

        if (ts.isIfStatement(node)) {
            visitIf(node, nesting, frame, false);
            return;
        }

        if (ts.isConditionalExpression(node)) {
            bump(frame, 1 + nesting, 1);
            visit(node.condition, nesting, frame);
            visit(node.whenTrue, nesting + 1, frame);
            visit(node.whenFalse, nesting + 1, frame);
            return;
        }

        if (ts.isSwitchStatement(node)) {
            bump(frame, 1 + nesting, 0);
            visit(node.expression, nesting, frame);
            visit(node.caseBlock, nesting + 1, frame);
            return;
        }

        if (ts.isCatchClause(node)) {
            bump(frame, 1 + nesting, 1);

            if (node.variableDeclaration) {
                visit(node.variableDeclaration, nesting, frame);
            }

            visit(node.block, nesting + 1, frame);
            return;
        }

        if (ts.isBinaryExpression(node)) {
            let operator = node.operatorToken.kind;

            if (LOGICAL.has(operator)) {
                bump(frame, isChainRoot(node) ? runs(node) : 0, 1);
            }
            else if (LOGICAL_ASSIGNMENT.has(operator)) {
                bump(frame, 0, 1);
            }
        }
        else if (ts.isCaseClause(node)) {
            bump(frame, 0, 1);
        }
        else if ((ts.isBreakStatement(node) || ts.isContinueStatement(node)) && node.label) {
            bump(frame, 1, 0);
        }
        else if ((ts.isParameterDeclaration(node) || ts.isBindingElement(node)) && node.initializer) {
            bump(frame, 0, 1);
        }
        else if (ts.isShorthandPropertyAssignment(node) && node.objectAssignmentInitializer) {
            bump(frame, 0, 1);
        }
        else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
            bump(frame, 0, node.questionDotToken ? 1 : 0);
        }
        else if (ts.isCallExpression(node)) {
            bump(frame, frame && isRecursive(node, frame) ? 1 : 0, node.questionDotToken ? 1 : 0);
        }

        children(node, nesting, frame);
    }

    // `else if` and `else` are +1 without a nesting increment; an `else if` body nests like its `if`
    function visitIf(node: ts.IfStatement, nesting: number, frame: Frame | undefined, chained: boolean): void {
        bump(frame, chained ? 1 : 1 + nesting, 1);
        visit(node.expression, nesting, frame);
        visit(node.thenStatement, nesting + 1, frame);

        let other = node.elseStatement;

        if (!other) {
            return;
        }

        if (ts.isIfStatement(other)) {
            visitIf(other, nesting, frame, true);
            return;
        }

        bump(frame, 1, 0);
        visit(other, nesting + 1, frame);
    }

    children(sf, 0, undefined);

    return out;
}

// Logical operators of one expression in source order, looking through parentheses
function operators(node: ts.Node, out: ts.SyntaxKind[]): ts.SyntaxKind[] {
    while (ts.isParenthesizedExpression(node)) {
        node = node.expression;
    }

    if (isLogical(node)) {
        operators(node.left, out);
        out.push(node.operatorToken.kind);
        operators(node.right, out);
    }

    return out;
}

// Each run of like operators is one increment: `a && b && c || d` is 2
function runs(node: ts.BinaryExpression): number {
    let ops = operators(node, []),
        count = 1;

    for (let i = 1, n = ops.length; i < n; i++) {
        if (ops[i] !== ops[i - 1]) {
            count++;
        }
    }

    return count;
}


export default { anchorOf, measure, measureFile };
export type { Measure };
