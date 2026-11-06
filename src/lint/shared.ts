import type { Context, ESTree, SourceCode } from '@oxlint/plugins';

import path from 'path';


type FunctionNode = ESTree.ArrowFunctionExpression | ESTree.Function;

type Gap = {
    newlines: number;
    range: [number, number];
};


const LEADING_WHITESPACE = /^[ \t]*/;

const TEST_FILE = /(?:^|[\\/])(?:__tests__|tests?)[\\/]|\.(?:spec|test)\.[cm]?[jt]sx?$/;


function declarationNames(node: ESTree.Node, names: Set<string>): void {
    switch (node.type) {
        case 'VariableDeclaration':
            for (let i = 0, n = node.declarations.length; i < n; i++) {
                let id = node.declarations[i].id;

                if (id.type === 'Identifier') {
                    names.add(id.name);
                }
            }

            break;
        case 'ClassDeclaration':
        case 'FunctionDeclaration':
        case 'TSDeclareFunction':
        case 'TSEnumDeclaration':
        case 'TSInterfaceDeclaration':
        case 'TSTypeAliasDeclaration':
            if (node.id !== null) {
                names.add(node.id.name);
            }

            break;
    }
}

function defaultNames(declaration: ESTree.Node, names: Set<string>): void {
    let value = unwrap(declaration);

    if (value.type === 'Identifier') {
        names.add(value.name);
    }
    else if (value.type === 'ObjectExpression') {
        for (let i = 0, n = value.properties.length; i < n; i++) {
            let property = value.properties[i];

            if (property.type === 'Property' && property.value.type === 'Identifier') {
                names.add(property.value.name);
            }
        }
    }
    else {
        declarationNames(value, names);
    }
}

function isFunction(node: ESTree.Node): node is FunctionNode {
    return node.type === 'ArrowFunctionExpression' || node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression';
}

function specifierNames(node: ESTree.ExportNamedDeclaration, names: Set<string>): void {
    for (let i = 0, n = node.specifiers.length; i < n; i++) {
        let local = node.specifiers[i].local;

        if (local.type === 'Identifier') {
            names.add(local.name);
        }
    }
}

function unwrap(node: ESTree.Node): ESTree.Node {
    let current = node;

    while (current.type === 'TSAsExpression' || current.type === 'TSSatisfiesExpression' || current.type === 'ParenthesizedExpression') {
        current = current.expression;
    }

    return current;
}


const enclosingFunction = (node: ESTree.Node): FunctionNode | null => {
    let current = node.parent;

    while (current !== null) {
        if (isFunction(current)) {
            return current;
        }

        current = current.parent;
    }

    return null;
};

// Names a module exports: inline `export` declarations, `export { a }`, `export default a` and the
// shorthand members of `export default { a, b }`
const exportedNames = (program: ESTree.Program): Set<string> => {
    let names = new Set<string>();

    for (let i = 0, n = program.body.length; i < n; i++) {
        let statement = program.body[i];

        if (statement.type === 'ExportNamedDeclaration') {
            if (statement.declaration) {
                declarationNames(statement.declaration, names);
            }
            else if (!statement.source) {
                specifierNames(statement, names);
            }
        }
        else if (statement.type === 'ExportDefaultDeclaration') {
            defaultNames(statement.declaration, names);
        }
        else if (statement.type === 'TSExportAssignment' && statement.expression.type === 'Identifier') {
            names.add(statement.expression.name);
        }
    }

    return names;
};

// Whitespace between two adjacent statements: a comment on the line `previous` ends belongs to
// it, any other comment belongs to `next`
const gap = (sourceCode: SourceCode, previous: ESTree.Node, next: ESTree.Node): Gap => {
    let comments = sourceCode.getCommentsBefore(next),
        end = previous.end,
        line = previous.loc.end.line,
        start = next.start;

    for (let i = 0, n = comments.length; i < n; i++) {
        let comment = comments[i];

        if (comment.loc.start.line !== line) {
            start = comment.start;
            break;
        }

        end = comment.end;
        line = comment.loc.end.line;
    }

    return {
        newlines: sourceCode.text.slice(end, start).split('\n').length - 1,
        range: [end, start]
    };
};

const indentation = (sourceCode: SourceCode, node: ESTree.Node): string => {
    let text = sourceCode.text;

    return LEADING_WHITESPACE.exec(text.slice(text.lastIndexOf('\n', node.start - 1) + 1, node.start))?.[0] ?? '';
};

const isTestFile = (context: Context): boolean => {
    return TEST_FILE.test(path.relative(context.cwd, context.filename));
};


export { enclosingFunction, exportedNames, gap, indentation, isTestFile };
export type { FunctionNode };
