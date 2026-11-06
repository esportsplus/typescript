import { computeLineStarts } from 'typescript/ast/scanner';
import { getEntrySourceFiles } from '../adapter';

import type * as ts from '../adapter';
import type { Diagnostic } from '../kernel/types';
import type { Module, Use } from './modules';

import entries from './entries';
import location from '../kernel/location';
import manifests from '../package/manifest';
import modules from './modules';
import path from 'path';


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
    let out: Diagnostic[] = [];

    for (let [name, node] of module.exports) {
        if (used?.has(name) || (name !== modules.DEFAULT && used?.has(modules.ALL)) || ignore.has(`${relative}#${name}`)) {
            continue;
        }

        let what = name === modules.DEFAULT ? 'the default export' : `"${name}"`;

        out.push(diagnostic(module.source, node.getStart(module.source), node.end,
            `${what} is exported but no other project file imports it; drop the export, or add "${relative}#${name}" to deadcode.ignore if it is deliberate.`));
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
        reached = reach(graph.modules, [...entry.files, ...consumers]),
        seeds: Use[] = [],
        diagnostics: Diagnostic[] = [],
        ignore = ignored(options);

    for (let file of reached) {
        seeds.push(...graph.modules.get(file)!.uses);
    }

    for (let file of entry.files) {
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

    for (let [field, name] of entries.unused(manifest.data, root, graph.specifiers, compilerOptions.types ?? [], entry)) {
        diagnostics.push({
            channel: 'deadcode',
            location: manifest.locate(field, name),
            message: `"${name}" is in ${field} but nothing imports it; remove it.`,
            related: [],
        });
    }

    return { diagnostics, inputs: [manifest.file, ...entry.inputs] };
};


export default { check };
