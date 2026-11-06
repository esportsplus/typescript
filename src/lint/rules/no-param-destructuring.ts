import type { Context, ESTree, Rule, Visitor } from '@oxlint/plugins';
import type { FunctionNode } from '../shared';
import { isTestFile } from '../shared';


const meta = {
    docs: {
        description: 'No destructuring in function parameters outside tests; read properties explicitly'
    },
    messages: {
        destructured: 'Do not destructure parameters; take the value and read its properties explicitly'
    },
    schema: [],
    type: 'suggestion'
} satisfies Rule['meta'];


function check(context: Context, node: FunctionNode): void {
    for (let i = 0, n = node.params.length; i < n; i++) {
        let param = pattern(node.params[i]);

        if (param !== null) {
            context.report({ messageId: 'destructured', node: param });
        }
    }
}

function pattern(node: ESTree.Node): ESTree.Node | null {
    switch (node.type) {
        case 'ArrayPattern':
        case 'ObjectPattern':
            return node;
        case 'AssignmentPattern':
            return pattern(node.left);
        case 'RestElement':
            return pattern(node.argument);
        case 'TSParameterProperty':
            return pattern(node.parameter);
        default:
            return null;
    }
}


const create = (context: Context): Visitor => {
    if (isTestFile(context)) {
        return {};
    }

    return {
        ArrowFunctionExpression(node) {
            check(context, node);
        },
        FunctionDeclaration(node) {
            check(context, node);
        },
        FunctionExpression(node) {
            check(context, node);
        }
    };
};


export default { create, meta } satisfies Rule;
