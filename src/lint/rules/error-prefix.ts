import type { Context, ESTree, Rule, Visitor } from '@oxlint/plugins';

import fs from 'fs';
import path from 'path';


// Error constructors and the argument holding the message
const ERRORS = new Map([
    ['AggregateError', 1],
    ['Error', 0],
    ['EvalError', 0],
    ['RangeError', 0],
    ['ReferenceError', 0],
    ['SyntaxError', 0],
    ['TypeError', 0],
    ['URIError', 0]
]);

const QUOTE = /^['"]/;

const meta = {
    docs: {
        description: 'Error messages (`Error`, its built-in subclasses, with or without `new`) start with `<package.json name>: ` (or `${PACKAGE_NAME}: `)'
    },
    fixable: 'code',
    messages: {
        prefix: "Error message must start with '{{prefix}}'"
    },
    schema: [],
    type: 'suggestion'
} satisfies Rule['meta'];


function check(context: Context, node: ESTree.CallExpression | ESTree.NewExpression, prefix: string): void {
    if (node.callee.type !== 'Identifier') {
        return;
    }

    let index = ERRORS.get(node.callee.name);

    if (index === undefined || node.arguments.length <= index) {
        return;
    }

    let message = head(node.arguments[index]);

    if (message === null || prefixed(message, prefix)) {
        return;
    }

    // `${x}...` may already expand to the prefix, so prepending it could double it
    let fixable = message.type === 'Literal' || message.quasis[0].value.raw !== '' || message.expressions.length === 0;

    context.report({
        data: { prefix },
        fix: fixable ? (fixer) => fixer.insertTextAfterRange([message.start, message.start + 1], prefix) : undefined,
        messageId: 'prefix',
        node: message
    });
}

// The leftmost string of a message, or null when the message is not a literal the rule can read
function head(node: ESTree.Node): ESTree.StringLiteral | ESTree.TemplateLiteral | null {
    if (node.type === 'BinaryExpression' && node.operator === '+') {
        return head(node.left);
    }

    if (node.type === 'TemplateLiteral' || isString(node)) {
        return node;
    }

    return null;
}

function isString(node: ESTree.Node): node is ESTree.StringLiteral {
    return node.type === 'Literal' && !('regex' in node) && QUOTE.test(String(node.raw));
}

// Nearest package.json with a `name`, walking up from `directory`
function lookup(directory: string): string | null {
    let name = read(path.join(directory, 'package.json')),
        parent = path.dirname(directory);

    if (name === null && parent !== directory) {
        name = lookup(parent);
    }

    return name;
}

function prefixed(node: ESTree.StringLiteral | ESTree.TemplateLiteral, prefix: string): boolean {
    if (node.type === 'Literal') {
        return node.value.startsWith(prefix);
    }

    let first = node.quasis[0].value.raw;

    if (first.startsWith(prefix)) {
        return true;
    }

    let expression = node.expressions[0];

    return first === ''
        && expression !== undefined
        && expression.type === 'Identifier'
        && expression.name === 'PACKAGE_NAME'
        && node.quasis[1].value.raw.startsWith(': ');
}

function read(file: string): string | null {
    if (!fs.existsSync(file)) {
        return null;
    }

    let data: unknown;

    try {
        data = JSON.parse(fs.readFileSync(file, 'utf8'));
    }
    catch {
        return null;
    }

    if (!(data instanceof Object) || !('name' in data)) {
        return null;
    }

    // package.json is this rule's I/O boundary: `name` is decoded here, once
    // oxlint-disable-next-line standards/no-runtime-typeof
    return typeof data.name === 'string' && data.name !== '' ? data.name : null;
}


const create = (context: Context): Visitor => {
    let name = lookup(path.dirname(path.resolve(context.cwd, context.filename)));

    if (name === null) {
        return {};
    }

    let prefix = `${name}: `;

    return {
        CallExpression(node) {
            check(context, node, prefix);
        },
        NewExpression(node) {
            check(context, node, prefix);
        }
    };
};


export default { create, meta } satisfies Rule;
