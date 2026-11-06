import { getEntrySourceFiles } from '../adapter';
import { isFunctionLike, locationOf, makeFunctionInfo } from '../kernel/ids';

import * as ts from '../adapter';

import type { FunctionLike, SourceLocation } from '../kernel/types';


type Frame = {
    measure: Measure;
    method: boolean;
    recursion: string | undefined;
};

type Loop = ts.DoStatement | ts.ForInStatement | ts.ForOfStatement | ts.ForStatement | ts.WhileStatement;

type Measure = {
    cognitive: number;
    cyclomatic: number;
    name: string;
    node: FunctionLike;
    sourceFile: ts.SourceFile;
};

type Walk = {
    out: Measure[];
    sf: ts.SourceFile;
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


// The function's name when present, else its first line: a squiggle over a whole body is noise
const anchorOf = (node: FunctionLike, sf: ts.SourceFile): SourceLocation => {
    if ('name' in node && node.name) {
        return locationOf(node.name, sf);
    }

    let location = locationOf(node, sf),
        newline = sf.text.indexOf('\n', location.pos);

    return { ...location, end: newline === -1 ? location.end : Math.min(location.end, newline) };
};


function bump(frame: Frame | undefined, cognitive: number, cyclomatic: number): void {
    if (!frame) {
        return;
    }

    frame.measure.cognitive += cognitive;
    frame.measure.cyclomatic += cyclomatic;
}

function children(walk: Walk, node: ts.Node, nesting: number, frame: Frame | undefined): void {
    ts.forEachChild(node, (child) => {
        visit(walk, child, nesting, frame);
    });
}

// A nested function starts one level below the structure it sits in; its increments are its own
function enter(walk: Walk, node: FunctionLike, nesting: number, parent: Frame | undefined): void {
    let name = makeFunctionInfo(node, walk.sf).name,
        frame: Frame = {
            measure: { cognitive: 0, cyclomatic: 1, name, node, sourceFile: walk.sf },
            method: ts.isMethodDeclaration(node),
            recursion: name === '<anonymous>' || ts.isConstructorDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)
                ? undefined
                : name,
        };

    walk.out.push(frame.measure);
    children(walk, node, parent ? nesting + 1 : 0, frame);
}

// Increments of the nodes whose children stay at the current nesting
function increment(node: ts.Node, frame: Frame | undefined): void {
    if (ts.isBinaryExpression(node)) {
        logical(node, frame);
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

function isLoop(node: ts.Node): node is Loop {
    return ts.isDoStatement(node)
        || ts.isForInStatement(node)
        || ts.isForOfStatement(node)
        || ts.isForStatement(node)
        || ts.isWhileStatement(node);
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

function logical(node: ts.BinaryExpression, frame: Frame | undefined): void {
    let operator = node.operatorToken.kind;

    if (LOGICAL.has(operator)) {
        bump(frame, isChainRoot(node) ? runs(node) : 0, 1);
    }
    else if (LOGICAL_ASSIGNMENT.has(operator)) {
        bump(frame, 0, 1);
    }
}


// Every function in the project's own files, each with its own cognitive and cyclomatic score
const measure = (program: ts.Program): Measure[] => {
    let files = getEntrySourceFiles(program),
        out: Measure[] = [];

    for (let i = 0, n = files.length; i < n; i++) {
        out.push(...measureFile(files[i]!));
    }

    return out;
};

const measureFile = (sf: ts.SourceFile): Measure[] => {
    let walk: Walk = { out: [], sf };

    children(walk, sf, 0, undefined);

    return walk.out;
};


// Structures that nest what they guard; false when `node` is none of them
function nest(walk: Walk, node: ts.Node, nesting: number, frame: Frame | undefined): boolean {
    if (isFunctionLike(node)) {
        enter(walk, node, nesting, frame);
        return true;
    }

    if (isLoop(node)) {
        visitLoop(walk, node, nesting, frame);
        return true;
    }

    if (ts.isIfStatement(node)) {
        visitIf(walk, node, nesting, frame, false);
        return true;
    }

    if (ts.isConditionalExpression(node)) {
        bump(frame, 1 + nesting, 1);
        visit(walk, node.condition, nesting, frame);
        visit(walk, node.whenTrue, nesting + 1, frame);
        visit(walk, node.whenFalse, nesting + 1, frame);
        return true;
    }

    if (ts.isSwitchStatement(node)) {
        bump(frame, 1 + nesting, 0);
        visit(walk, node.expression, nesting, frame);
        visit(walk, node.caseBlock, nesting + 1, frame);
        return true;
    }

    if (ts.isCatchClause(node)) {
        visitCatch(walk, node, nesting, frame);
        return true;
    }

    return false;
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

function visit(walk: Walk, node: ts.Node, nesting: number, frame: Frame | undefined): void {
    if (nest(walk, node, nesting, frame)) {
        return;
    }

    increment(node, frame);
    children(walk, node, nesting, frame);
}

function visitCatch(walk: Walk, node: ts.CatchClause, nesting: number, frame: Frame | undefined): void {
    bump(frame, 1 + nesting, 1);

    if (node.variableDeclaration) {
        visit(walk, node.variableDeclaration, nesting, frame);
    }

    visit(walk, node.block, nesting + 1, frame);
}

// `else if` and `else` are +1 without a nesting increment; an `else if` body nests like its `if`
function visitIf(walk: Walk, node: ts.IfStatement, nesting: number, frame: Frame | undefined, chained: boolean): void {
    bump(frame, chained ? 1 : 1 + nesting, 1);
    visit(walk, node.expression, nesting, frame);
    visit(walk, node.thenStatement, nesting + 1, frame);

    let other = node.elseStatement;

    if (!other) {
        return;
    }

    if (ts.isIfStatement(other)) {
        visitIf(walk, other, nesting, frame, true);
        return;
    }

    bump(frame, 1, 0);
    visit(walk, other, nesting + 1, frame);
}

function visitLoop(walk: Walk, node: Loop, nesting: number, frame: Frame | undefined): void {
    let body = node.statement;

    bump(frame, 1 + nesting, 1);
    ts.forEachChild(node, (child) => {
        visit(walk, child, child === body ? nesting + 1 : nesting, frame);
    });
}


export default { anchorOf, measure, measureFile };
export type { Measure };
