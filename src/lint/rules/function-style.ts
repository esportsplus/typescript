import type { Context, ESTree, Fix, Fixer, Rule, SourceCode, Visitor } from '@oxlint/plugins';
import type { FunctionNode } from '../shared';
import { enclosingFunction, exportedNames, indentation } from '../shared';


type FixFn = ((fixer: Fixer) => Fix) | undefined;


const meta = {
    docs: {
        description: 'Internal functions are `function` declarations; exported functions are `const` arrows'
    },
    fixable: 'code',
    messages: {
        exported: "Exported function '{{name}}' must be a `const` arrow",
        internal: "Internal function '{{name}}' must be a `function` declaration"
    },
    schema: [],
    type: 'suggestion'
} satisfies Rule['meta'];


// `function f(a): R { ... }` as `const f = (a): R => { ... };`, unless the rewrite could change behavior:
// a generator, overloads, `this`/`arguments`, a call that runs before the declaration (hoisting), or a
// generic arrow in TSX
function arrow(context: Context, node: ESTree.Function, bound: Set<ESTree.Node>, overloaded: Set<string>): FixFn {
    let body = node.body,
        id = node.id;

    if (id === null || body === null || node.generator || bound.has(node) || overloaded.has(id.name) || hoisted(context, node)) {
        return undefined;
    }

    if (node.typeParameters && context.filename.endsWith('x')) {
        return undefined;
    }

    let head = signature(context.sourceCode, node, body.start);

    if (head === null) {
        return undefined;
    }

    let text = `const ${id.name} = ${node.async ? 'async ' : ''}${head} => ${context.sourceCode.getText(body)};`;

    return (fixer) => fixer.replaceText(node, text);
}

function bind(bound: Set<ESTree.Node>, node: ESTree.Node): void {
    let owner = enclosingFunction(node);

    while (owner !== null && owner.type === 'ArrowFunctionExpression') {
        owner = enclosingFunction(owner);
    }

    if (owner !== null) {
        bound.add(owner);
    }
}

// `const f = (a) => { ... };` as `function f(a) { ... }`
function declaration(context: Context, node: ESTree.VariableDeclaration): FixFn {
    let declarator = node.declarations[0],
        init = declarator.init,
        sourceCode = context.sourceCode;

    if (
        node.declarations.length !== 1 ||
        declarator.id.type !== 'Identifier' ||
        declarator.id.typeAnnotation ||
        init === null ||
        (init.type !== 'ArrowFunctionExpression' && init.type !== 'FunctionExpression') ||
        (init.type === 'FunctionExpression' && init.id !== null)
    ) {
        return undefined;
    }

    let prefix = `${init.async ? 'async ' : ''}function${init.generator ? '*' : ''} ${declarator.id.name}`;

    if (init.type === 'FunctionExpression') {
        let body = init.body,
            head = body === null ? null : signature(sourceCode, init, body.start);

        return head === null || body === null ? undefined : (fixer) => fixer.replaceText(node, `${prefix}${head} ${sourceCode.getText(body)}`);
    }

    let expression = init.body;

    if (expression === null) {
        return undefined;
    }

    let arrowToken = sourceCode.getTokenBefore(expression, { filter: (token) => token.value === '=>' }),
        head = arrowToken === null ? null : signature(sourceCode, init, arrowToken.start);

    if (arrowToken === null || head === null) {
        return undefined;
    }

    let body = sourceCode.text.slice(arrowToken.end, init.end).trim();

    if (expression.type !== 'BlockStatement') {
        if (expression.loc.start.line !== expression.loc.end.line) {
            return undefined;
        }

        let indent = indentation(sourceCode, node);

        body = `{\n${indent}    return ${body};\n${indent}}`;
    }

    return (fixer) => fixer.replaceText(node, `${prefix}${head} ${body}`);
}

// A reference outside any function body that precedes the declaration runs during module init,
// where a hoisted function works and a `const` would throw
function hoisted(context: Context, node: ESTree.Function): boolean {
    let variables = context.sourceCode.getDeclaredVariables(node);

    for (let i = 0, n = variables.length; i < n; i++) {
        let references = variables[i].references;

        for (let j = 0, m = references.length; j < m; j++) {
            let identifier = references[j].identifier;

            if (identifier.start < node.start && enclosingFunction(identifier) === null) {
                return true;
            }
        }
    }

    return false;
}

function overloads(program: ESTree.Program): Set<string> {
    let names = new Set<string>();

    for (let i = 0, n = program.body.length; i < n; i++) {
        let node = program.body[i],
            target = node.type === 'ExportNamedDeclaration' && node.declaration ? node.declaration : node;

        if (target.type === 'TSDeclareFunction' && target.id !== null && !target.declare) {
            names.add(target.id.name);
        }
    }

    return names;
}

function report(context: Context, program: ESTree.Program, bound: Set<ESTree.Node>): void {
    let exported = exportedNames(program),
        overloaded = overloads(program);

    for (let i = 0, n = program.body.length; i < n; i++) {
        let node = program.body[i];

        if (node.type === 'VariableDeclaration') {
            variables(context, node, exported);
            continue;
        }

        let target = (node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration') && node.declaration ? node.declaration : node;

        if (target.type !== 'FunctionDeclaration' || (node === target && (target.id === null || !exported.has(target.id.name)))) {
            continue;
        }

        context.report({
            data: { name: target.id?.name ?? 'default' },
            fix: node.type === 'ExportDefaultDeclaration' ? undefined : arrow(context, target, bound, overloaded),
            messageId: 'exported',
            node: target.id ?? target
        });
    }
}

// Type parameters, parameters and return type: `<T>(a: T): R`; a bare arrow parameter gains parens
function signature(sourceCode: SourceCode, node: FunctionNode, end: number): string | null {
    let first = sourceCode.getFirstToken(node, { skip: node.async ? 1 : 0 });

    if (first === null) {
        return null;
    }

    if (node.type === 'ArrowFunctionExpression' && first.value !== '(' && first.value !== '<') {
        return `(${sourceCode.text.slice(first.start, end).trimEnd()})`;
    }

    let open = node.typeParameters ?? sourceCode.getFirstToken(node, { filter: (token) => token.value === '(' });

    return open === null ? null : sourceCode.text.slice(open.start, end).trimEnd();
}

function variables(context: Context, node: ESTree.VariableDeclaration, exported: Set<string>): void {
    for (let i = 0, n = node.declarations.length; i < n; i++) {
        let declarator = node.declarations[i],
            init = declarator.init;

        if (
            declarator.id.type !== 'Identifier' ||
            exported.has(declarator.id.name) ||
            init === null ||
            (init.type !== 'ArrowFunctionExpression' && init.type !== 'FunctionExpression')
        ) {
            continue;
        }

        context.report({
            data: { name: declarator.id.name },
            fix: declaration(context, node),
            messageId: 'internal',
            node: declarator.id
        });
    }
}


const create = (context: Context): Visitor => {
    let bound = new Set<ESTree.Node>();

    return {
        Identifier(node) {
            if (node.name === 'arguments') {
                bind(bound, node);
            }
        },
        'Program:exit'(node) {
            report(context, node, bound);
        },
        ThisExpression(node) {
            bind(bound, node);
        }
    };
};


export default { create, meta } satisfies Rule;
