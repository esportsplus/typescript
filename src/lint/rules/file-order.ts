import type { Context, ESTree, Rule, Visitor } from '@oxlint/plugins';
import { exportedNames, gap } from '../shared';


const CONSTANTS = 2;

const EXPORT = 5;

const EXPORTED = 4;

const IMPORTS = 0;

const INTERNAL = 3;

const SECTIONS = ['imports', 'types', 'constants/variables', 'internal functions', 'exported functions/classes', 'the export statement'];

const TYPES = 1;

const meta = {
    docs: {
        description: 'Top-level sections in order (imports, types, constants/variables, internal functions, exported functions/classes, export statement), two blank lines apart'
    },
    fixable: 'whitespace',
    messages: {
        blank: 'Expected two blank lines between {{previous}} and {{next}}',
        order: '{{section}} must come before {{after}}'
    },
    schema: [],
    type: 'layout'
} satisfies Rule['meta'];


function classify(node: ESTree.Node, exported: Set<string>): number | null {
    switch (node.type) {
        case 'ImportDeclaration':
        case 'TSImportEqualsDeclaration':
            return IMPORTS;
        case 'TSEnumDeclaration':
        case 'TSInterfaceDeclaration':
        case 'TSModuleDeclaration':
        case 'TSTypeAliasDeclaration':
            return TYPES;
        case 'VariableDeclaration':
            return node.declare ? TYPES : variable(node, exported);
        case 'ClassDeclaration':
        case 'FunctionDeclaration':
        case 'TSDeclareFunction':
            if (node.declare) {
                return TYPES;
            }

            return node.id !== null && exported.has(node.id.name) ? EXPORTED : INTERNAL;
        case 'ExportNamedDeclaration':
            return node.declaration ? classify(node.declaration, exported) : EXPORT;
        case 'ExportDefaultDeclaration':
            return defaulted(node.declaration);
        case 'ExportAllDeclaration':
        case 'TSExportAssignment':
        case 'TSNamespaceExportDeclaration':
            return EXPORT;
        default:
            return null;
    }
}

function defaulted(declaration: ESTree.Node): number {
    switch (declaration.type) {
        case 'ClassDeclaration':
        case 'FunctionDeclaration':
            return EXPORTED;
        case 'TSInterfaceDeclaration':
            return TYPES;
        default:
            return EXPORT;
    }
}

function isCallable(node: ESTree.Node | null): boolean {
    return node !== null && (node.type === 'ArrowFunctionExpression' || node.type === 'ClassExpression' || node.type === 'FunctionExpression');
}

function variable(node: ESTree.VariableDeclaration, exported: Set<string>): number {
    for (let i = 0, n = node.declarations.length; i < n; i++) {
        let declarator = node.declarations[i];

        if (declarator.id.type !== 'Identifier' || !exported.has(declarator.id.name) || !isCallable(declarator.init)) {
            return CONSTANTS;
        }
    }

    return EXPORTED;
}


const create = (context: Context): Visitor => {
    return {
        Program(program) {
            let exported = exportedNames(program),
                highest = -1,
                previous: { node: ESTree.Node; section: number } | null = null,
                reported = false;

            for (let i = 0, n = program.body.length; i < n; i++) {
                let node = program.body[i],
                    section = classify(node, exported);

                if (section === null) {
                    previous = null;
                    continue;
                }

                if (section < highest && !reported) {
                    reported = true;
                    context.report({
                        data: { after: SECTIONS[highest], section: SECTIONS[section] },
                        messageId: 'order',
                        node
                    });
                }

                highest = Math.max(highest, section);

                if (previous !== null && previous.section !== section) {
                    let between = gap(context.sourceCode, previous.node, node);

                    if (between.newlines !== 3) {
                        context.report({
                            data: { next: SECTIONS[section], previous: SECTIONS[previous.section] },
                            fix: (fixer) => fixer.replaceTextRange(between.range, '\n\n\n'),
                            messageId: 'blank',
                            node
                        });
                    }
                }

                previous = { node, section };
            }
        }
    };
};


export default { create, meta } satisfies Rule;
