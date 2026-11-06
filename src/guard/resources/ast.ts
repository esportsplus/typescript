import * as ts from '../adapter';

import { unwrap } from '../kernel/ast';
import { isFunctionLike } from '../kernel/ids';


type CallLike = ts.CallExpression | ts.NewExpression;


const strip = (expr: ts.Expression): ts.Expression => {
    return unwrap(expr, { assertions: true, awaits: true });
};

const isCallLike = (n: ts.Node): n is CallLike => {
    return ts.isCallExpression(n) || ts.isNewExpression(n);
};

const isAssignment = (n: ts.Node): n is ts.BinaryExpression => {
    return ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken;
};

const isThisProperty = (n: ts.Node): n is ts.PropertyAccessExpression => {
    return ts.isPropertyAccessExpression(n) && n.expression.kind === ts.SyntaxKind.ThisKeyword;
};

// A container living on the instance, which outlives the current call.
const isThisRooted = (expr: ts.Expression): boolean => {
    let cur = expr;

    while (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
        cur = cur.expression;
    }

    return cur.kind === ts.SyntaxKind.ThisKeyword;
};

const containsMatch = (
    node: ts.Node,
    pred: (n: ts.Node) => boolean,
    descendIntoFunctions = false,
    descend: (n: ts.Node) => boolean = () => true,
): boolean => {
    let found = false,
        rec = (n: ts.Node): void => {
            if (found) {
                return;
            }

            if (n !== node && !descendIntoFunctions && isFunctionLike(n)) {
                return;
            }

            if (pred(n)) {
                found = true;
                return;
            }

            if (descend(n)) {
                ts.forEachChild(n, rec);
            }
        };

    rec(node);

    return found;
};

// Pre-order walk of `root` that does not cross into nested functions.
const forEachOwnNode = (root: ts.Node, cb: (n: ts.Node) => void): void => {
    let rec = (n: ts.Node): void => {
        if (n !== root && isFunctionLike(n)) {
            return;
        }

        cb(n);
        ts.forEachChild(n, rec);
    };

    rec(root);
};

const isExitStatement = (n: ts.Node): boolean => {
    return ts.isReturnStatement(n) || ts.isThrowStatement(n) || ts.isBreakStatement(n) || ts.isContinueStatement(n);
};

// Climb to the statement whose parent is the enclosing block.
const enclosingStatement = (node: ts.Node): ts.Node => {
    let n = node;

    while (n.parent && !ts.isBlock(n.parent) && !ts.isSourceFile(n.parent)) {
        n = n.parent;
    }

    return n;
};

const bindingDeclOf = (call: CallLike): ts.VariableDeclaration | undefined => {
    let parent = bindingParentOf(call).parent;

    return ts.isVariableDeclaration(parent) ? parent : undefined;
};


function bindingParentOf(call: CallLike): ts.Node {
    let parent: ts.Node = call;

    while (
        parent.parent &&
        (ts.isParenthesizedExpression(parent.parent) ||
            ts.isNonNullExpression(parent.parent) ||
            ts.isAsExpression(parent.parent) ||
            ts.isAwaitExpression(parent.parent))
    ) {
        parent = parent.parent;
    }

    return parent;
}


// `NodeFlags.AwaitUsing` is `Using` | a bit `Const` shares, so the `Using` bit alone tells a
// `using`/`await using` binding from a plain `const`/`let`.
const isUsingList = (list: ts.Node | undefined): boolean => {
    return !!list && ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Using) !== 0;
};

// A call whose value is bound to a variable, a property initializer, or `this.x = …`.
const isInitializer = (call: CallLike): boolean => {
    let parent = bindingParentOf(call),
        target = parent.parent;

    return (
        bindingDeclOf(call) !== undefined ||
        (ts.isPropertyDeclaration(target) && target.initializer === parent) ||
        (isAssignment(target) && target.right === parent && isThisProperty(target.left))
    );
};

const classMembers = (cls: ts.Node): ReadonlyArray<ts.Node> => {
    return (cls as { members?: ReadonlyArray<ts.Node> }).members ?? [];
};

const className = (cls: ts.Node): string => {
    let name = (cls as { name?: ts.Identifier }).name;

    return name && ts.isIdentifier(name) ? name.text : '<anonymous>';
};


export {
    bindingDeclOf,
    type CallLike,
    classMembers,
    className,
    containsMatch,
    enclosingStatement,
    forEachOwnNode,
    isAssignment,
    isCallLike,
    isExitStatement,
    isInitializer,
    isThisProperty,
    isThisRooted,
    isUsingList,
    strip,
};
