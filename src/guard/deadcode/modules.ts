import {
    forEachChild,
    isBindingElement,
    isCallExpression,
    isClassDeclaration,
    isEnumDeclaration,
    isExportAssignment,
    isExportDeclaration,
    isFunctionDeclaration,
    isIdentifier,
    isImportDeclaration,
    isInterfaceDeclaration,
    isMetaProperty,
    isModuleDeclaration,
    isNamedImports,
    isNamespaceExport,
    isNamespaceImport,
    isNoSubstitutionTemplateLiteral,
    isPropertyAccessExpression,
    isPropertyAssignment,
    isQualifiedName,
    isStringLiteral,
    isTypeAliasDeclaration,
    isVariableStatement,
    SyntaxKind,
} from '../adapter';
import { hasModifier } from '../kernel/ast';

import type * as ts from '../adapter';

import checkers from '../checker';


type Module = {
    // Project files any of its specifiers reach
    readonly edges: Set<string>;
    // Exported name -> the node naming it
    readonly exports: Map<string, ts.Node>;
    // Exported name -> the project file and name it re-exports (`*` for `export * as ns`)
    readonly links: Map<string, Use>;
    readonly source: ts.SourceFile;
    // Project files `export * from` re-exports
    readonly stars: string[];
    readonly uses: Use[];
};

type Modules = {
    readonly modules: Map<string, Module>;
    // Specifiers no project file answers: packages, built-ins, `/// <reference types>`, and what `require.resolve`
    // and its kin locate
    readonly specifiers: Set<string>;
};

type Specifier = ts.NoSubstitutionTemplateLiteral | ts.StringLiteral;

// A name another module takes from `file`; `*` is every name but `default`
type Use = {
    readonly file: string;
    readonly name: string;
};


const ALL = '*';

const DEFAULT = 'default';


function bindings(name: ts.BindingName, out: ts.Identifier[]): void {
    if (isIdentifier(name)) {
        out.push(name);

        return;
    }

    for (let element of name.elements) {
        if (isBindingElement(element) && element.name !== undefined) {
            bindings(element.name, out);
        }
    }
}

// `export function f`, `export default class`, `export let a, { b } = …`, `export = x`
function declared(node: ts.Statement, module: Module): void {
    if (isExportAssignment(node)) {
        module.exports.set(DEFAULT, node);

        return;
    }

    if (!hasModifier(node, SyntaxKind.ExportKeyword)) {
        return;
    }

    let name = nameOf(node);

    if (hasModifier(node, SyntaxKind.DefaultKeyword)) {
        module.exports.set(DEFAULT, name ?? node);
    }
    else if (isVariableStatement(node)) {
        let names: ts.Identifier[] = [];

        for (let declaration of node.declarationList.declarations) {
            bindings(declaration.name, names);
        }

        for (let i = 0, n = names.length; i < n; i++) {
            module.exports.set(names[i]!.text, names[i]!);
        }
    }
    else if (name !== undefined && isIdentifier(name)) {
        module.exports.set(name.text, name);
    }
}

function imported(node: ts.ImportDeclaration, target: string | undefined, module: Module): void {
    let clause = node.importClause;

    if (target === undefined || clause === undefined) {
        return;
    }

    if (clause.name) {
        module.uses.push({ file: target, name: DEFAULT });
    }

    let bound = clause.namedBindings;

    if (bound === undefined) {
        return;
    }

    if (isNamedImports(bound)) {
        for (let element of bound.elements) {
            module.uses.push({ file: target, name: (element.propertyName ?? element.name).text });
        }

        return;
    }

    let names = members(module.source, bound.name.text);

    for (let name of names ?? [ALL, DEFAULT]) {
        module.uses.push({ file: target, name });
    }
}

// `require.resolve`, `import.meta.resolve`, or the `resolve` of a `createRequire(…)` / `module.createRequire(…)` result
function isLocator(callee: ts.Expression): boolean {
    if (!isPropertyAccessExpression(callee) || callee.name.text !== 'resolve') {
        return false;
    }

    let target = callee.expression;

    if (isCallExpression(target)) {
        let factory = isPropertyAccessExpression(target.expression) ? target.expression.name : target.expression;

        return isIdentifier(factory) && factory.text === 'createRequire';
    }

    return (isIdentifier(target) && target.text === 'require')
        || (isMetaProperty(target) && target.name.text === 'meta');
}

// The string-literal specifiers a file locates without importing them, through a call `isLocator` accepts
function located(sf: ts.SourceFile): string[] {
    let out: string[] = [];

    if (!sf.text.includes('resolve')) {
        return out;
    }

    let visit = (node: ts.Node): void => {
        if (isCallExpression(node) && isLocator(node.expression)) {
            let specifier = node.arguments[0];

            if (specifier !== undefined && (isStringLiteral(specifier) || isNoSubstitutionTemplateLiteral(specifier))) {
                out.push(specifier.text);
            }
        }

        forEachChild(node, visit);
    };

    forEachChild(sf, visit);

    return out;
}

// The names `local.x` / `local.X` reads off a namespace import, or undefined when the namespace escapes whole
function members(sf: ts.SourceFile, local: string): string[] | undefined {
    let names: string[] = [],
        whole = false,
        visit = (node: ts.Node): void => {
            if (!isIdentifier(node) || node.text !== local) {
                forEachChild(node, visit);

                return;
            }

            let parent = node.parent;

            if (isPropertyAccessExpression(parent) || isPropertyAssignment(parent)) {
                if (isPropertyAccessExpression(parent) && parent.expression === node) {
                    names.push(parent.name.text);
                }
            }
            else if (isQualifiedName(parent)) {
                names.push(parent.right.text);
            }
            else if (!isNamespaceImport(parent)) {
                whole = true;
            }
        };

    visit(sf);

    return whole ? undefined : names;
}

function nameOf(node: ts.Statement): ts.Node | undefined {
    return isClassDeclaration(node) || isEnumDeclaration(node) || isFunctionDeclaration(node)
        || isInterfaceDeclaration(node) || isModuleDeclaration(node) || isTypeAliasDeclaration(node)
        ? node.name
        : undefined;
}

function reexported(node: ts.ExportDeclaration, target: string | undefined, module: Module): void {
    let clause = node.exportClause;

    if (clause === undefined) {
        if (target !== undefined) {
            module.stars.push(target);
        }

        return;
    }

    if (isNamespaceExport(clause)) {
        module.exports.set(clause.name.text, clause.name);

        if (target !== undefined) {
            module.links.set(clause.name.text, { file: target, name: ALL });
        }

        return;
    }

    for (let element of clause.elements) {
        module.exports.set(element.name.text, element.name);

        if (target !== undefined && node.moduleSpecifier !== undefined) {
            module.links.set(element.name.text, { file: target, name: (element.propertyName ?? element.name).text });
        }
    }
}

// Resolves every specifier of every file in one round-trip; answers outside the project are left out
function resolve(program: ts.Program, sources: ReadonlyArray<ts.SourceFile>, project: ReadonlySet<string>): Map<ts.Node, string> {
    let calls: [Specifier, string][] = [],
        out = new Map<ts.Node, string>();

    for (let i = 0, n = sources.length; i < n; i++) {
        for (let node of specifiersOf(sources[i]!)) {
            calls.push([node, sources[i]!.fileName]);
        }
    }

    let found = checkers.batch(program, 'getResolvedModuleFromModuleSpecifier', calls);

    for (let i = 0, n = calls.length; i < n; i++) {
        let file = found[i]?.resolvedFileName;

        if (file !== undefined && project.has(file)) {
            out.set(calls[i]![0], file);
        }
    }

    return out;
}

function specifiersOf(sf: ts.SourceFile): Specifier[] {
    return sf.imports.filter((node) => isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node));
}

function statements(module: Module, targets: Map<ts.Node, string>): void {
    for (let node of module.source.statements) {
        if (isImportDeclaration(node)) {
            imported(node, targets.get(node.moduleSpecifier), module);
        }
        else if (isExportDeclaration(node)) {
            reexported(node, node.moduleSpecifier && targets.get(node.moduleSpecifier), module);
        }
        else {
            declared(node, module);
        }
    }
}


// What each project file exports, imports and re-exports; `import()`, `require()`, `import x = require()`
// and `import('…')` types take every name, since which ones is not syntactic
const collect = (program: ts.Program, sources: ReadonlyArray<ts.SourceFile>): Modules => {
    let modules = new Map<string, Module>(),
        specifiers = new Set<string>(),
        targets = resolve(program, sources, new Set(sources.map((sf) => sf.fileName)));

    for (let i = 0, n = sources.length; i < n; i++) {
        let source = sources[i]!,
            module: Module = { edges: new Set(), exports: new Map(), links: new Map(), source, stars: [], uses: [] };

        for (let node of specifiersOf(source)) {
            let target = targets.get(node);

            if (target === undefined) {
                specifiers.add(node.text);
                continue;
            }

            module.edges.add(target);

            if (!isImportDeclaration(node.parent) && !isExportDeclaration(node.parent)) {
                module.uses.push({ file: target, name: ALL }, { file: target, name: DEFAULT });
            }
        }

        let references = source.typeReferenceDirectives.map((reference) => reference.fileName);

        for (let specifier of [...references, ...located(source)]) {
            specifiers.add(specifier);
        }

        statements(module, targets);
        modules.set(source.fileName, module);
    }

    return { modules, specifiers };
};

// Every (file, name) the seeds take (each a project file), followed through re-exports: a name a file does not declare
// itself comes from its `export *` modules, and `*` takes each of them whole
const propagate = (modules: ReadonlyMap<string, Module>, seeds: ReadonlyArray<Use>): Map<string, Set<string>> => {
    let queue = [...seeds],
        used = new Map<string, Set<string>>();

    while (queue.length > 0) {
        let { file, name } = queue.pop()!,
            names = used.get(file) ?? new Set<string>(),
            module = modules.get(file)!;

        if (names.has(name)) {
            continue;
        }

        names.add(name);
        used.set(file, names);

        for (let [exported, link] of module.links) {
            if (exported === name || (name === ALL && exported !== DEFAULT)) {
                queue.push(link, ...(link.name === ALL ? [{ file: link.file, name: DEFAULT }] : []));
            }
        }

        // `export *` forwards neither `default` nor a name the module declares itself
        if (name !== DEFAULT && (name === ALL || !module.exports.has(name))) {
            for (let star of module.stars) {
                queue.push({ file: star, name });
            }
        }
    }

    return used;
};


export default { ALL, collect, DEFAULT, propagate };
export type { Module, Use };
