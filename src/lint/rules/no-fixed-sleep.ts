import type { Context, ESTree, Rule, Visitor } from '@oxlint/plugins';
import { isTestFile } from '../shared';


const DECIMAL = /^\d[\d_]*(?:\.[\d_]+)?$/;

const SLEEPS = new Set(['delay', 'setTimeout', 'sleep']);

const meta = {
    docs: {
        description: 'Tests wait on the condition, never a fixed sleep'
    },
    messages: {
        sleep: 'Fixed {{ms}}ms sleep: wait on the condition instead (poll it with a waitFor-style helper and a timeout)'
    },
    schema: [],
    type: 'problem'
} satisfies Rule['meta'];


// A literal delay: `100`, `2 * 1000`
function delay(node: ESTree.Node | undefined): number | null {
    if (node === undefined) {
        return null;
    }

    if (node.type === 'Literal') {
        return node.raw !== null && DECIMAL.test(node.raw) ? Number(node.raw.replaceAll('_', '')) : null;
    }

    if (node.type !== 'BinaryExpression') {
        return null;
    }

    let left = delay(node.left),
        right = delay(node.right);

    if (left === null || right === null) {
        return null;
    }

    switch (node.operator) {
        case '*':
            return left * right;
        case '+':
            return left + right;
        default:
            return null;
    }
}

function name(node: ESTree.Node): string | null {
    if (node.type === 'Identifier') {
        return node.name;
    }

    return node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier' ? node.property.name : null;
}

// `new Promise((r) => setTimeout(r, 100))` and `new Promise((r) => { setTimeout(r, 100); })`
function promised(node: ESTree.NewExpression): number | null {
    let executor = node.arguments[0];

    if (name(node.callee) !== 'Promise' || executor === undefined || (executor.type !== 'ArrowFunctionExpression' && executor.type !== 'FunctionExpression')) {
        return null;
    }

    let body = executor.body;

    if (body === null) {
        return null;
    }

    let statements = body.type === 'BlockStatement' ? body.body : [body];

    for (let i = 0, n = statements.length; i < n; i++) {
        let statement = statements[i],
            expression = statement.type === 'ExpressionStatement' ? statement.expression : statement;

        if (expression.type === 'CallExpression' && name(expression.callee) === 'setTimeout') {
            return delay(expression.arguments[1]);
        }
    }

    return null;
}


const create = (context: Context): Visitor => {
    if (!isTestFile(context)) {
        return {};
    }

    return {
        AwaitExpression(node) {
            let argument = node.argument,
                ms: number | null = null;

            if (argument.type === 'CallExpression') {
                let callee = name(argument.callee);

                ms = callee !== null && SLEEPS.has(callee) ? delay(argument.arguments[0]) : null;
            }
            else if (argument.type === 'NewExpression') {
                ms = promised(argument);
            }

            if (ms !== null) {
                context.report({ data: { ms }, messageId: 'sleep', node });
            }
        }
    };
};


export default { create, meta } satisfies Rule;
