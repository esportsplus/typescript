import type { Context, ESTree, Rule, Visitor } from '@oxlint/plugins';
import { enclosingFunction, isTestFile } from '../shared';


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
        return DECIMAL.test(String(node.raw)) ? Number(String(node.raw).replaceAll('_', '')) : null;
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

// The awaited `new Promise(...)` whose executor runs `node` directly: `(r) => setTimeout(r, 100)` or
// `(r) => { setTimeout(r, 100); }`
function promised(node: ESTree.CallExpression): ESTree.AwaitExpression | null {
    let executor = enclosingFunction(node);

    if (executor === null || (executor.body !== node && (node.parent.type !== 'ExpressionStatement' || node.parent.parent !== executor.body))) {
        return null;
    }

    let promise = executor.parent;

    if (promise.type !== 'NewExpression' || promise.arguments[0] !== executor || name(promise.callee) !== 'Promise') {
        return null;
    }

    return promise.parent.type === 'AwaitExpression' ? promise.parent : null;
}


const create = (context: Context): Visitor => {
    if (!isTestFile(context)) {
        return {};
    }

    return {
        AwaitExpression(node) {
            let argument = node.argument;

            if (argument.type !== 'CallExpression') {
                return;
            }

            let callee = name(argument.callee),
                ms = callee !== null && SLEEPS.has(callee) ? delay(argument.arguments[0]) : null;

            if (ms !== null) {
                context.report({ data: { ms }, messageId: 'sleep', node });
            }
        },
        CallExpression(node) {
            if (name(node.callee) !== 'setTimeout') {
                return;
            }

            let awaited = promised(node),
                ms = awaited === null ? null : delay(node.arguments[1]);

            if (awaited !== null && ms !== null) {
                context.report({ data: { ms }, messageId: 'sleep', node: awaited });
            }
        }
    };
};


export default { create, meta } satisfies Rule;
