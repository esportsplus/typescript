import type { Context, ESTree, Fix, Fixer, Rule, Scope, SourceCode, Visitor } from '@oxlint/plugins';
import type { FunctionNode } from '../shared';
import { enclosingFunction, exportedNames, indentation } from '../shared';


type FixFn = ((fixer: Fixer) => Fix) | undefined;

type State = {
    // Functions that use `this`/`arguments`
    bound: Set<ESTree.Node>;
    // Where calls that run during module load start
    calls: number[];
};


const meta = {
    docs: {
        description: 'Internal functions are `function` declarations; exported functions are `const` arrows'
    },
    fixable: 'code',
    messages: {
        exported: "Exported function '{{name}}' must be a `const` arrow",
        exportedDefault: 'Default-exported function must be a `const` arrow: `const {{name}} = () => ...; export default {{name}}`',
        internal: "Internal function '{{name}}' must be a `function` declaration"
    },
    schema: [],
    type: 'suggestion'
} satisfies Rule['meta'];


// `function f(a): R { ... }` as `const f = (a): R => { ... };`, unless the rewrite could change behavior:
// a generator, overloads, `this`/`arguments`, a call that may run before the declaration (hoisting), or
// a generic arrow in TSX
function arrow(context: Context, node: ESTree.Function, state: State, overloaded: Set<string>): FixFn {
    let body = node.body,
        id = node.id;

    if (id === null || body === null || node.generator || state.bound.has(node) || overloaded.has(id.name) || hoisted(context, node, state.calls)) {
        return undefined;
    }

    if (node.typeParameters && context.filename.endsWith('x')) {
        return undefined;
    }

    let text = `const ${id.name} = ${node.async ? 'async ' : ''}${signature(context.sourceCode, node, body.start)} => ${context.sourceCode.getText(body)};`;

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

    if (init.type !== 'ArrowFunctionExpression') {
        let text = `${prefix}${signature(sourceCode, init, init.end)}`;

        return (fixer) => fixer.replaceText(node, text);
    }

    let expression = init.body,
        arrowToken = sourceCode.text.lastIndexOf('=>', expression.start),
        head = signature(sourceCode, init, arrowToken),
        body = sourceCode.text.slice(arrowToken + 2, init.end).trim();

    if (expression.type !== 'BlockStatement') {
        if (expression.loc.start.line !== expression.loc.end.line) {
            return undefined;
        }

        let indent = indentation(sourceCode, node);

        body = `{\n${indent}    return ${body};\n${indent}}`;
    }

    return (fixer) => fixer.replaceText(node, `${prefix}${head} ${body}`);
}

// The module-level declaration whose name binds `node`, when there is one
function declarer(node: FunctionNode): ESTree.Node | null {
    let parent = node.parent;

    if (node.type === 'FunctionDeclaration') {
        return node;
    }

    return parent !== null && parent.type === 'VariableDeclarator' && parent.init === node ? parent : null;
}

// A reference outside any function body that precedes the declaration runs during module init,
// where a hoisted function works and a `const` would throw; any earlier load-time call might reach
// the function indirectly, so the rewrite is withheld after one too
function hoisted(context: Context, node: ESTree.Function, calls: number[]): boolean {
    for (let i = 0, n = calls.length; i < n; i++) {
        if (calls[i] < node.start) {
            return true;
        }
    }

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

// `Map`, `Object.freeze`: a callee rooted in a name this module never defines cannot reach its functions
function isGlobal(context: Context, callee: ESTree.Node): boolean {
    let root = callee;

    while (root.type === 'MemberExpression') {
        root = root.object;
    }

    if (root.type !== 'Identifier') {
        return false;
    }

    for (let scope: Scope | null = context.sourceCode.getScope(root); scope !== null; scope = scope.upper) {
        let variable = scope.set.get(root.name);

        if (variable !== undefined && variable.defs.length > 0) {
            return false;
        }
    }

    return true;
}

function loads(context: Context, state: State, node: ESTree.Node, callee: ESTree.Node): void {
    if (enclosingFunction(node) === null && !isGlobal(context, callee)) {
        state.calls.push(node.start);
    }
}

function outermost(node: ESTree.Node): FunctionNode | null {
    let current = enclosingFunction(node),
        outer: FunctionNode | null = null;

    while (current !== null) {
        outer = current;
        current = enclosingFunction(current);
    }

    return outer;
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

// A `let` assigned after its declaration cannot become a `function` declaration (TS2630)
function reassigned(context: Context, declarator: ESTree.VariableDeclarator): boolean {
    let variables = context.sourceCode.getDeclaredVariables(declarator);

    for (let i = 0, n = variables.length; i < n; i++) {
        let references = variables[i].references;

        for (let j = 0, m = references.length; j < m; j++) {
            if (references[j].isWrite() && !references[j].init) {
                return true;
            }
        }
    }

    return false;
}

function report(context: Context, program: ESTree.Program, state: State): void {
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

        // Read during module load before its declaration: only a hoisted function works there
        if (target.id !== null && required(context, target, target.start, new Set())) {
            continue;
        }

        if (node.type === 'ExportDefaultDeclaration') {
            context.report({ data: { name: target.id?.name ?? 'x' }, messageId: 'exportedDefault', node: target.id ?? target });
            continue;
        }

        context.report({
            data: { name: target.id?.name ?? 'default' },
            fix: arrow(context, target, state, overloaded),
            messageId: 'exported',
            node: target.id ?? target
        });
    }
}

// Whether the binding `node` declares is read during module load before `position`: directly, or from
// a module-level function that is itself read during load before it
function required(context: Context, node: ESTree.Node, position: number, seen: Set<ESTree.Node>): boolean {
    if (seen.has(node)) {
        return false;
    }

    seen.add(node);

    let variables = context.sourceCode.getDeclaredVariables(node);

    for (let i = 0, n = variables.length; i < n; i++) {
        let references = variables[i].references;

        for (let j = 0, m = references.length; j < m; j++) {
            let identifier = references[j].identifier,
                owner = outermost(identifier);

            if (owner === null) {
                if (identifier.start < position) {
                    return true;
                }

                continue;
            }

            let caller = declarer(owner);

            if (caller !== null && required(context, caller, position, seen)) {
                return true;
            }
        }
    }

    return false;
}

// From the type parameters (or the `(` opening the parameters) up to `end`: `<T>(a: T): R`; a bare
// arrow parameter (`a => a`) gains parens. Nothing before the parameters can hold a `(`
function signature(sourceCode: SourceCode, node: FunctionNode, end: number): string {
    let text = sourceCode.text,
        open = node.typeParameters?.start ?? text.indexOf('(', node.id?.end ?? node.start),
        param = node.params[0];

    if (node.type === 'ArrowFunctionExpression' && param !== undefined && (open === -1 || open > param.start)) {
        return `(${text.slice(param.start, end).trimEnd()})`;
    }

    return text.slice(open, end).trimEnd();
}

function variables(context: Context, node: ESTree.VariableDeclaration, exported: Set<string>): void {
    for (let i = 0, n = node.declarations.length; i < n; i++) {
        let declarator = node.declarations[i],
            init = declarator.init;

        if (
            declarator.id.type !== 'Identifier' ||
            exported.has(declarator.id.name) ||
            init === null ||
            (init.type !== 'ArrowFunctionExpression' && init.type !== 'FunctionExpression') ||
            (node.kind === 'let' && reassigned(context, declarator))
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
    let state: State = { bound: new Set(), calls: [] };

    return {
        CallExpression(node) {
            loads(context, state, node, node.callee);
        },
        Identifier(node) {
            if (node.name === 'arguments') {
                bind(state.bound, node);
            }
        },
        NewExpression(node) {
            loads(context, state, node, node.callee);
        },
        'Program:exit'(node) {
            report(context, node, state);
        },
        TaggedTemplateExpression(node) {
            loads(context, state, node, node.tag);
        },
        ThisExpression(node) {
            bind(state.bound, node);
        }
    };
};


export default { create, meta } satisfies Rule;
