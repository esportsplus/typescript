import type { Context, ESTree, Rule, Scope, SourceCode, Visitor } from '@oxlint/plugins';


type Loop = {
    init: ESTree.VariableDeclaration | null;
    node: ESTree.ForStatement;
    object: string;
    test: ESTree.BinaryExpression;
    unsafe: boolean;
};


const NAMES = ['n', 'm'];

const meta = {
    docs: {
        description: 'Index `for` loops cache `.length` in the header: `for (let i = 0, n = arr.length; i < n; i++)`'
    },
    fixable: 'code',
    messages: {
        cache: 'Cache `{{object}}.length` in the loop header (`{{name}} = {{object}}.length`) and compare against `{{name}}`',
        taken: 'Cache `{{object}}.length` in the loop header under a free name (`n` and `m` are taken)'
    },
    schema: [],
    type: 'suggestion'
} satisfies Rule['meta'];


// A local `n`/`m` the fix can declare: unbound in every enclosing scope and unused in the loop
function free(scope: Scope, text: string): string | null {
    for (let i = 0, n = NAMES.length; i < n; i++) {
        let name = NAMES[i];

        if (!new RegExp(`\\b${name}\\b`).test(text) && !visible(scope, name)) {
            return name;
        }
    }

    return null;
}

function inBody(loop: Loop, node: ESTree.Node): boolean {
    return node.start >= loop.node.body.start && node.end <= loop.node.body.end;
}

// `a`, `this.a`, `a.b.c`: an object whose text names the same array each pass
function isSimple(node: ESTree.Node): boolean {
    if (node.type === 'Identifier' || node.type === 'ThisExpression') {
        return true;
    }

    return node.type === 'MemberExpression' && !node.computed && !node.optional && isSimple(node.object);
}

// A call, `await`, `new` or `delete` (null `target`) in a loop body may change the array's length
// out of sight, so caching it is only safe without one; an assignment is unsafe when it targets the
// array or its length
function mutate(loops: Loop[], sourceCode: SourceCode, node: ESTree.Node, target: ESTree.Node | null): void {
    for (let i = 0, n = loops.length; i < n; i++) {
        let loop = loops[i];

        if (!inBody(loop, node)) {
            continue;
        }

        if (target === null) {
            loop.unsafe = true;
            continue;
        }

        let text = sourceCode.getText(target);

        if (text === loop.object || text === loop.object + '.length') {
            loop.unsafe = true;
        }
    }
}

function visible(scope: Scope, name: string): boolean {
    for (let current: Scope | null = scope; current !== null; current = current.upper) {
        if (current.set.has(name)) {
            return true;
        }
    }

    return false;
}


const create = (context: Context): Visitor => {
    let loops: Loop[] = [],
        sourceCode = context.sourceCode;

    return {
        AssignmentExpression(node) {
            mutate(loops, sourceCode, node, node.left);
        },
        AwaitExpression(node) {
            mutate(loops, sourceCode, node, null);
        },
        CallExpression(node) {
            mutate(loops, sourceCode, node, null);
        },
        ForStatement(node) {
            let test = node.test;

            if (
                test === null ||
                test.type !== 'BinaryExpression' ||
                (test.operator !== '<' && test.operator !== '<=') ||
                test.right.type !== 'MemberExpression' ||
                test.right.computed ||
                test.right.property.type !== 'Identifier' ||
                test.right.property.name !== 'length'
            ) {
                return;
            }

            let init = node.init !== null && node.init.type === 'VariableDeclaration' && node.init.kind !== 'const' ? node.init : null;

            loops.push({
                init,
                node,
                object: sourceCode.getText(test.right.object),
                test,
                unsafe: init === null || !isSimple(test.right.object)
            });
        },
        'ForStatement:exit'(node) {
            let loop = loops[loops.length - 1];

            if (loop === undefined || loop.node !== node) {
                return;
            }

            loops.pop();

            // An unsafe loop may legitimately see the length change, so it is left alone
            let init = loop.init;

            if (loop.unsafe || init === null) {
                return;
            }

            let name = free(sourceCode.getScope(node), sourceCode.getText(node));

            if (name === null) {
                context.report({ data: { object: loop.object }, messageId: 'taken', node: loop.test });
                return;
            }

            context.report({
                data: { name, object: loop.object },
                fix: (fixer) => [
                    fixer.insertTextAfter(init.declarations[init.declarations.length - 1], `, ${name} = ${loop.object}.length`),
                    fixer.replaceText(loop.test.right, name)
                ],
                messageId: 'cache',
                node: loop.test
            });
        },
        NewExpression(node) {
            mutate(loops, sourceCode, node, null);
        },
        TaggedTemplateExpression(node) {
            mutate(loops, sourceCode, node, null);
        },
        UnaryExpression(node) {
            if (node.operator === 'delete') {
                mutate(loops, sourceCode, node, null);
            }
        },
        UpdateExpression(node) {
            mutate(loops, sourceCode, node, node.argument);
        },
        YieldExpression(node) {
            mutate(loops, sourceCode, node, null);
        }
    };
};


export default { create, meta } satisfies Rule;
