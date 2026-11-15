import type { Context, ESTree, Rule, Visitor } from '@oxlint/plugins';
import { enclosingFunction } from '../shared';


const meta = {
    docs: {
        description: 'No named functions or multi-statement local arrows inside another function; returned/passed factory closures and 1-2 line wrappers are allowed'
    },
    messages: {
        mutates: "Move nested function '{{name}}' to module level and return the value it writes to '{{variable}}' or pass a context object instead",
        nested: "Move nested function '{{name}}' to module level and pass what it closes over as parameters"
    },
    schema: [],
    type: 'suggestion'
} satisfies Rule['meta'];


// The first variable of an enclosing function the nested one writes to; module state stays reachable once moved
function captured(context: Context, node: ESTree.Node): string | null {
    let through = context.sourceCode.getScope(node).through;

    for (let i = 0, n = through.length; i < n; i++) {
        let reference = through[i],
            variable = reference.resolved;

        if (reference.isWrite() && variable !== null && variable.scope.type !== 'global' && variable.scope.type !== 'module') {
            return variable.name;
        }
    }

    return null;
}

// Any read other than as the callee of a direct call hands the function to someone else
function escapes(context: Context, node: ESTree.Node): boolean {
    let variables = context.sourceCode.getDeclaredVariables(node);

    for (let i = 0, n = variables.length; i < n; i++) {
        let references = variables[i].references;

        for (let j = 0, m = references.length; j < m; j++) {
            let reference = references[j],
                identifier = reference.identifier,
                parent = identifier.parent;

            if (reference.init || reference.isWriteOnly() || (parent.type === 'CallExpression' && parent.callee === identifier)) {
                continue;
            }

            return true;
        }
    }

    return false;
}

function report(context: Context, fn: ESTree.Node, name: string, node: ESTree.Node): void {
    let variable = captured(context, fn);

    if (variable === null) {
        context.report({ data: { name }, messageId: 'nested', node });
    }
    else {
        context.report({ data: { name, variable }, messageId: 'mutates', node });
    }
}

// A body of at most two lines between its braces
function wrapper(body: ESTree.Node): boolean {
    return body.loc.start.line === body.loc.end.line || body.loc.end.line - body.loc.start.line - 1 <= 2;
}


const create = (context: Context): Visitor => {
    return {
        FunctionDeclaration(node) {
            if (node.id === null || node.body === null || enclosingFunction(node) === null || wrapper(node.body) || escapes(context, node)) {
                return;
            }

            report(context, node, node.id.name, node.id);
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
                wrapper(init.body) ||
                escapes(context, node)
            ) {
                return;
            }

            report(context, init, context.sourceCode.getText(node.id), node.id);
        }
    };
};


export default { create, meta } satisfies Rule;
