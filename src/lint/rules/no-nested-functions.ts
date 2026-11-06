import type { Context, ESTree, Rule, Visitor } from '@oxlint/plugins';
import type { FunctionNode } from '../shared';
import { enclosingFunction } from '../shared';


const meta = {
    docs: {
        description: 'No named functions or multi-statement local arrows inside another function; returned/passed factory closures and 1-2 line wrappers are allowed'
    },
    messages: {
        nested: "Move nested function '{{name}}' to module level and pass what it closes over as parameters"
    },
    schema: [],
    type: 'suggestion'
} satisfies Rule['meta'];


// A reference that hands the function to someone else: returned, passed as an argument, or placed in
// an object or array literal
function escapes(context: Context, node: ESTree.Node): boolean {
    let variables = context.sourceCode.getDeclaredVariables(node);

    for (let i = 0, n = variables.length; i < n; i++) {
        let references = variables[i].references;

        for (let j = 0, m = references.length; j < m; j++) {
            let identifier = references[j].identifier,
                parent = identifier.parent;

            if (
                parent.type === 'ArrayExpression' ||
                parent.type === 'ReturnStatement' ||
                (parent.type === 'ArrowFunctionExpression' && parent.body === identifier) ||
                ((parent.type === 'CallExpression' || parent.type === 'NewExpression') && parent.callee !== identifier) ||
                (parent.type === 'Property' && parent.value === identifier)
            ) {
                return true;
            }
        }
    }

    return false;
}

function wrapper(node: FunctionNode): boolean {
    let body = node.body;

    if (body === null || body.type !== 'BlockStatement') {
        return true;
    }

    return body.loc.start.line === body.loc.end.line || body.loc.end.line - body.loc.start.line - 1 <= 2;
}


const create = (context: Context): Visitor => {
    return {
        FunctionDeclaration(node) {
            if (node.id === null || enclosingFunction(node) === null || wrapper(node) || escapes(context, node)) {
                return;
            }

            context.report({ data: { name: node.id.name }, messageId: 'nested', node: node.id });
        },
        VariableDeclarator(node) {
            let init = node.init;

            if (
                init === null ||
                (init.type !== 'ArrowFunctionExpression' && init.type !== 'FunctionExpression') ||
                init.body === null ||
                init.body.type !== 'BlockStatement' ||
                init.body.body.length < 2 ||
                enclosingFunction(node) === null ||
                wrapper(init) ||
                escapes(context, node)
            ) {
                return;
            }

            context.report({ data: { name: context.sourceCode.getText(node.id) }, messageId: 'nested', node: node.id });
        }
    };
};


export default { create, meta } satisfies Rule;
