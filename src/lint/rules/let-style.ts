import type { Context, ESTree, Fix, Fixer, Rule, Visitor } from '@oxlint/plugins';
import { gap, indentation } from '../shared';


// A line break followed by a non-empty line: blank lines stay empty when a declarator is shifted
const CONTENT_LINE = /\n(?=[^\r\n])/g;

const meta = {
    docs: {
        description: 'Consecutive `let`s are one comma-separated `let` aligned to the first name; `const` is one per statement with a blank line between'
    },
    fixable: 'code',
    messages: {
        align: 'Align `{{name}}` with the first name of its `let`',
        constGap: 'Expected a blank line between `const` declarations',
        merge: 'Merge consecutive `let` declarations into one comma-separated `let`',
        mergeComment: 'Merge consecutive `let` declarations into one comma-separated `let` (not autofixed: move the comment between them first)',
        oneConst: 'Declare one `const` per statement'
    },
    schema: [],
    type: 'layout'
} satisfies Rule['meta'];


// Fixes rebuild indentation from columns, which only holds for space indentation
function align(context: Context, node: ESTree.VariableDeclaration): void {
    let column = node.declarations[0].loc.start.column,
        tabbed = indentation(context.sourceCode, node).includes('\t'),
        text = context.sourceCode.text;

    for (let i = 1, n = node.declarations.length; i < n; i++) {
        let declarator = node.declarations[i],
            start = text.lastIndexOf('\n', declarator.start - 1) + 1;

        if (declarator.loc.start.column === column || text.slice(start, declarator.start).trim() !== '') {
            continue;
        }

        context.report({
            data: { name: context.sourceCode.getText(declarator.id) },
            fix: declarator.loc.start.line === declarator.loc.end.line && !tabbed && !text.slice(start, declarator.start).includes('\t')
                ? (fixer) => fixer.replaceTextRange([start, declarator.start], ' '.repeat(column))
                : undefined,
            messageId: 'align',
            node: declarator
        });
    }
}

function constGap(context: Context, previous: ESTree.Node, next: ESTree.Node): void {
    let between = gap(context.sourceCode, previous, next);

    if (between.newlines >= 2) {
        return;
    }

    context.report({
        fix: (fixer) => fixer.replaceTextRange(between.range, '\n\n' + indentation(context.sourceCode, next)),
        messageId: 'constGap',
        node: next
    });
}

function declaration(node: ESTree.Node, kind: string): ESTree.VariableDeclaration | null {
    let target = node.type === 'ExportNamedDeclaration' && node.declaration ? node.declaration : node;

    return target.type === 'VariableDeclaration' && target.kind === kind && !target.declare ? target : null;
}

// A function-valued `let` stays its own statement so function-style can still rewrite it
function isFunction(node: ESTree.VariableDeclaration): boolean {
    for (let i = 0, n = node.declarations.length; i < n; i++) {
        let init = node.declarations[i].init;

        if (init !== null && (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression')) {
            return true;
        }
    }

    return false;
}

function isLet(node: ESTree.Node): node is ESTree.VariableDeclaration {
    return node.type === 'VariableDeclaration' && node.kind === 'let' && !node.declare;
}

function list(context: Context, statements: ESTree.Node[]): void {
    for (let i = 0, n = statements.length; i < n; i++) {
        let node = statements[i],
            constant = declaration(node, 'const');

        if (constant !== null) {
            oneConst(context, node, constant);

            if (i > 0 && declaration(statements[i - 1], 'const') !== null) {
                constGap(context, statements[i - 1], node);
            }

            continue;
        }

        if (!isLet(node) || isFunction(node)) {
            continue;
        }

        let run = [node];

        while (i + 1 < n) {
            let next = statements[i + 1];

            if (!isLet(next) || isFunction(next)) {
                break;
            }

            run.push(next);
            i++;
        }

        if (run.length > 1) {
            merge(context, run);
        }
    }
}

// The first declarator of a later `let` becomes a continuation, so its inner lines (indented from
// that `let`) shift right by the width of `let `; a multi-line template literal would change, so
// such a declarator is not moved
function merge(context: Context, run: ESTree.VariableDeclaration[]): void {
    let commented = false,
        first = run[0],
        sourceCode = context.sourceCode,
        target = indentation(sourceCode, first).length + 4,
        texts: string[] = [],
        unfixable = false;

    for (let i = 0, n = run.length; i < n; i++) {
        let node = run[i];

        if (i > 0 && sourceCode.commentsExistBetween(run[i - 1], node)) {
            commented = true;
        }

        if (indentation(sourceCode, node).includes('\t')) {
            unfixable = true;
        }

        for (let j = 0, m = node.declarations.length; j < m; j++) {
            let declarator = node.declarations[j],
                multiline = declarator.loc.start.line !== declarator.loc.end.line,
                text = sourceCode.getText(declarator);

            if (multiline && texts.length > 0 && (declarator.loc.start.column !== target || text.includes('`'))) {
                unfixable = true;
            }

            texts.push(multiline && i > 0 && j === 0 ? text.replace(CONTENT_LINE, '\n    ') : text);
        }
    }

    let last = run[run.length - 1];

    context.report({
        fix: commented || unfixable
            ? undefined
            : (fixer) => fixer.replaceTextRange([first.start, last.end], 'let ' + texts.join(',\n' + ' '.repeat(target)) + ';'),
        messageId: commented ? 'mergeComment' : 'merge',
        node: run[1]
    });
}

function oneConst(context: Context, statement: ESTree.Node, node: ESTree.VariableDeclaration): void {
    if (node.declarations.length < 2) {
        return;
    }

    let multiline = node.declarations.some((d) => d.loc.start.line !== d.loc.end.line),
        prefix = statement === node ? 'const ' : 'export const ',
        separator = '\n\n' + indentation(context.sourceCode, statement);

    context.report({
        fix: multiline
            ? undefined
            : (fixer: Fixer): Fix => fixer.replaceText(
                statement,
                node.declarations.map((d) => prefix + context.sourceCode.getText(d) + ';').join(separator)
            ),
        messageId: 'oneConst',
        node
    });
}


const create = (context: Context): Visitor => {
    return {
        BlockStatement(node) {
            list(context, node.body);
        },
        Program(node) {
            list(context, node.body);
        },
        StaticBlock(node) {
            list(context, node.body);
        },
        SwitchCase(node) {
            list(context, node.consequent);
        },
        TSModuleBlock(node) {
            list(context, node.body);
        },
        VariableDeclaration(node) {
            if (node.kind === 'let') {
                align(context, node);
            }
        }
    };
};


export default { create, meta } satisfies Rule;
