import { computeLineStarts } from 'typescript/ast/scanner';
import { forEachChild, getEntrySourceFiles, isExportDeclaration, isExportSpecifier, isIdentifier } from '../adapter';

import type * as ts from '../adapter';
import type { Diagnostic } from '../kernel/types';
import type { Module, Use } from './modules';

import entries from './entries';
import location from '../kernel/location';
import manifests from '../package/manifest';
import modules from './modules';
import path from 'path';
import stylesheets from './stylesheets';


type Checked = {
    diagnostics: Diagnostic[];
    inputs: string[];
};


const CODE = /\.[cm]?[jt]sx?$/;

// Tests, benchmarks and the root `*.config.*` files (vitest, vite) import the project but are never checked
const CONSUMER_DIRECTORY = new Set(['__tests__', 'bench', 'benchmark', 'benchmarks', 'test', 'tests']);

const CONSUMER_FILE = /\.(?:bench|spec|test)\.[cm]?[jt]sx?$/;

const ROOT_CONFIG = /^[^/]+\.config\.[cm]?[jt]s$/;


function diagnostic(source: ts.SourceFile, pos: number, end: number, message: string): Diagnostic {
    return { channel: 'deadcode', location: location.at(source.fileName, computeLineStarts(source.text), pos, end), message, related: [] };
}

function exported(module: Module, used: ReadonlySet<string> | undefined, ignore: ReadonlySet<string>, relative: string): Diagnostic[] {
    let counts: Map<string, number> | undefined,
        out: Diagnostic[] = [];

    for (let [name, node] of module.exports) {
        if (used?.has(name) || (name !== modules.DEFAULT && used?.has(modules.ALL)) || ignore.has(`${relative}#${name}`)) {
            continue;
        }

        let local = localName(node),
            what = name === modules.DEFAULT ? 'the default export' : `"${name}"`;

        counts ??= references(module.source);

        // Only the declaration names it, so dropping the export leaves an unused local (TS6133)
        let fix = local !== undefined && (counts.get(local) ?? 0) <= 1
            ? 'nothing in its own file uses it either; delete the declaration'
            : 'drop the export';

        out.push(diagnostic(module.source, node.getStart(module.source), node.end,
            `${what} is exported but no other project file imports it; ${fix}, or add "${relative}#${name}" to deadcode.ignore if it is deliberate.`));
    }

    return out;
}

function ignored(options: unknown): Set<string> {
    let ignore = manifests.isRecord(options) && Array.isArray(options['ignore']) ? options['ignore'] : [];

    return new Set(ignore.filter((entry) => typeof entry === 'string').map((entry) => entry.replace(/^\.\//, '')));
}

function isConsumer(relative: string): boolean {
    let parts = relative.split('/');

    return CONSUMER_DIRECTORY.has(parts[0]!) || parts.includes('__tests__') || CONSUMER_FILE.test(relative) || ROOT_CONFIG.test(relative);
}

// The local binding an export names, undefined for a re-export or an anonymous default
function localName(node: ts.Node): string | undefined {
    if (!isIdentifier(node)) {
        return undefined;
    }

    let parent = node.parent;

    if (!isExportSpecifier(parent)) {
        return node.text;
    }

    let declaration = parent.parent.parent;

    return isExportDeclaration(declaration) && declaration.moduleSpecifier !== undefined
        ? undefined
        : (parent.propertyName ?? parent.name).text;
}

function reach(graph: ReadonlyMap<string, Module>, roots: Iterable<string>): Set<string> {
    let queue = [...roots],
        reached = new Set<string>(queue);

    while (queue.length > 0) {
        for (let edge of graph.get(queue.pop()!)!.edges) {
            if (!reached.has(edge)) {
                reached.add(edge);
                queue.push(edge);
            }
        }
    }

    return reached;
}

// How often each name appears in `source` as an identifier, outside export lists
function references(source: ts.SourceFile): Map<string, number> {
    let counts = new Map<string, number>();

    function visit(node: ts.Node): void {
        if (isExportSpecifier(node)) {
            return;
        }

        if (isIdentifier(node)) {
            counts.set(node.text, (counts.get(node.text) ?? 0) + 1);
        }

        forEachChild(node, visit);
    }

    forEachChild(source, visit);

    return counts;
}


// Unused exports, unreachable files and unused dependencies, from the package's entry points and its tests.
// Without a package.json there are no entry points, so nothing is reported
const check = (program: ts.Program, options: unknown, projectRoot: string): Checked => {
    let manifest = manifests.load(projectRoot);

    if (manifest === undefined || manifest.invalid !== undefined) {
        return { diagnostics: [], inputs: [`${projectRoot.replace(/\\/g, '/')}/package.json`] };
    }

    let root = manifest.file.slice(0, manifest.file.lastIndexOf('/')),
        sources = getEntrySourceFiles(program).filter((sf) => CODE.test(sf.fileName)),
        consumers = new Set<string>(sources.map((sf) => sf.fileName).filter((file) => isConsumer(path.posix.relative(root, file)))),
        compilerOptions = program.getCompilerOptions(),
        graph = modules.collect(program, sources),
        entry = entries.resolve(manifest.data, compilerOptions, root, sources.map((sf) => sf.fileName), consumers),
        ignore = ignored(options),
        starts = [
            ...entry.files,
            ...sources.map((sf) => sf.fileName).filter((file) => ignore.has(path.posix.relative(root, file))),
        ],
        reached = reach(graph.modules, [...starts, ...consumers]),
        seeds: Use[] = [],
        diagnostics: Diagnostic[] = [];

    for (let file of reached) {
        seeds.push(...graph.modules.get(file)!.uses);
    }

    for (let file of starts) {
        seeds.push({ file, name: modules.ALL }, { file, name: modules.DEFAULT });
    }

    let used = modules.propagate(graph.modules, seeds);

    for (let [file, module] of graph.modules) {
        if (consumers.has(file)) {
            continue;
        }

        if (!reached.has(file)) {
            diagnostics.push(diagnostic(module.source, 0, 0, 'file is not reachable from any package entry point or test; delete it, or import it from code that is.'));
            continue;
        }

        diagnostics.push(...exported(module, used.get(file), ignore, path.posix.relative(root, file)));
    }

    let sheets: string[] = [],
        types = compilerOptions.types ?? [],
        unused = entries.unused(manifest.data, root, graph.specifiers, types, entry);

    // The stylesheets are read only for a package no module uses
    if (unused.length > 0) {
        let { inputs, packages } = stylesheets.used(program, manifest.data, root);

        sheets = inputs;
        unused = entries.unused(manifest.data, root, [...graph.specifiers, ...packages], types, entry);
    }

    for (let [field, name] of unused) {
        if (ignore.has(`package.json#${name}`)) {
            continue;
        }

        diagnostics.push({
            channel: 'deadcode',
            location: manifest.locate(field, name),
            message: `"${name}" is in ${field} but nothing imports it; remove it, or add "package.json#${name}" to deadcode.ignore if it is deliberate.`,
            related: [],
        });
    }

    return { diagnostics, inputs: [manifest.file, ...entry.inputs, ...sheets] };
};


export default { check };
