import type { Context, ESTree, Rule, Visitor } from '@oxlint/plugins';
import { enclosingFunction, exportedNames, gap } from '../shared';


// A module-level read of a class or `const`/`let` function: the section the binding sits in, and
// where the read is
type Dependency = {
    section: number;
    start: number;
};

type Placed = {
    node: ESTree.Node;
    section: number;
};


const CONSTANTS = 2;

const EXPORT = 5;

const EXPORTED = 4;

const IMPORTS = 0;

const INTERNAL = 3;

const LABEL_LENGTH = 40;

const SECTIONS = ['imports', 'types', 'constants/variables', 'internal functions', 'exported functions/classes', 'the export statement'];

const TYPES = 1;

const meta = {
    docs: {
        description: 'Top-level sections in order (imports, types, constants/variables, internal functions, exported functions/classes, export statement), two blank lines apart'
    },
    fixable: 'whitespace',
    messages: {
        blank: 'Expected two blank lines between {{previous}} and {{next}}',
        order: '{{section}} must come before {{after}}: move it above `{{target}}` (line {{line}})'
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

// A class or `const`/`let` function is not hoisted, so a constant initialized from one at module
// load must follow it; such a constant is placed in the latest section it reads from
function dependencies(context: Context, node: ESTree.Node, section: number, reads: Dependency[]): void {
    let target = (node.type === 'ExportDefaultDeclaration' || node.type === 'ExportNamedDeclaration') && node.declaration ? node.declaration : node;

    if (section <= CONSTANTS || (target.type !== 'ClassDeclaration' && target.type !== 'VariableDeclaration')) {
        return;
    }

    let variables = context.sourceCode.getDeclaredVariables(target);

    for (let i = 0, n = variables.length; i < n; i++) {
        let references = variables[i].references;

        for (let j = 0, m = references.length; j < m; j++) {
            let identifier = references[j].identifier;

            if (identifier.start > node.end && enclosingFunction(identifier) === null && !isType(identifier)) {
                reads.push({ section, start: identifier.start });
            }
        }
    }
}

function isCallable(node: ESTree.Node | null): boolean {
    return node !== null && (node.type === 'ArrowFunctionExpression' || node.type === 'ClassExpression' || node.type === 'FunctionExpression');
}

// `x: Registry`, `typeof Registry`: a type position reads nothing at runtime
function isType(identifier: ESTree.Node): boolean {
    let parent = identifier.parent;

    return parent !== null && (parent.type === 'TSTypeQuery' || parent.type === 'TSTypeReference' || parent.type === 'TSQualifiedName');
}

function label(context: Context, node: ESTree.Node): string {
    let text = context.sourceCode.getText(node),
        line = text.split('\n', 1)[0].trim();

    return line.length > LABEL_LENGTH ? line.slice(0, LABEL_LENGTH) + '...' : line;
}

// The latest section a constant's initializer reads from at module load, or `section` when later
function placed(node: ESTree.Node, section: number, reads: Dependency[]): number {
    if (section !== CONSTANTS) {
        return section;
    }

    for (let i = 0, n = reads.length; i < n; i++) {
        let dependency = reads[i];

        if (dependency.start >= node.start && dependency.start < node.end) {
            section = Math.max(section, dependency.section);
        }
    }

    return section;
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
                firsts: Placed[] = [],
                previous: Placed | null = null,
                reads: Dependency[] = [];

            for (let i = 0, n = program.body.length; i < n; i++) {
                let node = program.body[i],
                    own = classify(node, exported);

                if (own === null) {
                    previous = null;
                    continue;
                }

                let section = placed(node, own, reads);

                dependencies(context, node, section, reads);

                // The earliest statement of a later section is the one this must move above
                let target: Placed | null = null;

                for (let j = 0, m = firsts.length; j < m; j++) {
                    let first = firsts[j];

                    if (first.section > section && (target === null || first.node.start < target.node.start)) {
                        target = first;
                    }
                }

                if (target !== null) {
                    context.report({
                        data: {
                            after: SECTIONS[target.section],
                            line: String(target.node.loc.start.line),
                            section: SECTIONS[own],
                            target: label(context, target.node)
                        },
                        messageId: 'order',
                        node
                    });
                }

                if (!firsts.some((first) => first.section === section)) {
                    firsts.push({ node, section });
                }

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
