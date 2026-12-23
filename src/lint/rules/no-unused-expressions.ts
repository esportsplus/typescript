import type { Context, ESTree, Rule, Visitor } from '@oxlint/plugins';


const meta = {
    docs: {
        description: 'An expression statement does something: core `no-unused-expressions`, except that a property read (`state.count;`) counts, as it subscribes a reactive effect'
    },
    messages: {
        unused: 'Expected an assignment, a call or a property read; this expression does nothing'
    },
    schema: [],
    type: 'problem'
} satisfies Rule['meta'];

const ACTS = new Set([
    'AssignmentExpression',
    'AwaitExpression',
    'CallExpression',
    'ImportExpression',
    'NewExpression',
    'UpdateExpression',
    'YieldExpression'
]);

const OPERATORS = new Set(['delete', 'void']);


function acts(expression: ESTree.Node): boolean {
    let node = unwrap(expression);

    if (node.type === 'UnaryExpression') {
        return OPERATORS.has(node.operator);
    }

    return ACTS.has(node.type) || (node.type === 'MemberExpression' && reads(node.object));
}

// A path from a variable or `this`; on a call's result (`expect(x).toBe;`) the read is a call left unfinished
function reads(expression: ESTree.Node): boolean {
    let node = unwrap(expression);

    return node.type === 'MemberExpression' ? reads(node.object) : node.type === 'Identifier' || node.type === 'ThisExpression';
}

// The expression inside parentheses, an optional chain or a cast
function unwrap(node: ESTree.Node): ESTree.Node {
    switch (node.type) {
        case 'ChainExpression':
        case 'ParenthesizedExpression':
        case 'TSAsExpression':
        case 'TSNonNullExpression':
        case 'TSSatisfiesExpression':
        case 'TSTypeAssertion':
            return unwrap(node.expression);
        default:
            return node;
    }
}


const create = (context: Context): Visitor => {
    return {
        ExpressionStatement(node) {
            // `'use strict'` and the like
            if (('directive' in node && node.directive) || acts(node.expression)) {
                return;
            }

            context.report({ messageId: 'unused', node });
        }
    };
};


export default { create, meta } satisfies Rule;
