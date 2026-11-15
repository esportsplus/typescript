import type { Plugin, SharedContext, Warning } from '../../types';
import type { SourceMapV3 } from '../../sourcemap';
import type { Store } from '../cache';

import cache from '../cache';
import languageService from '../../language-service';
import shared from '../../../shared';


// A build-mode transform result, valid while the module's text (and what it relied on) is unchanged
type Cached = {
    dependencies: string[];
    hash: string;
    modules: [string, string][];
    output: Output | null;
    warnings: Warning[];
};

type Compiled = {
    output: Output | null;
    warnings: Warning[];
};

// Hosts compiled as one: each file is compiled once, by `executor`, with the plugins of every member
// that would have compiled it, in plugin order, against one program
type Group = {
    // Files members before the executor left to it, by key: the hash of the code given and who deferred it
    deferred: Map<string, { hash: string; hosts: Set<Host> }[]>;
    executor: Host;
    // Files the executor compiled for the members after it: the hash of the code it passed on
    handled: Map<string, string[]>;
    members: Host[];
    name: string;
};

type Host = {
    // The plugin Vite runs for this host: the host itself, or a wrapper delegating to it
    entry: object | null;
    index: number;
    name: string;
    plugins: Plugin[];
    root: string;
    tsconfig: string | null;
    // A wrapper replaced the host's transform: it may do work around each compile, which must happen in its own call
    wrapped: boolean;
};

type Output = {
    code: string;
    map: SourceMapV3;
};

// The hosts of one build (one resolved config), and the groups they form once all have registered
type Registry = {
    groups: Map<Host, Group> | null;
    hosts: Host[];
    plugins: readonly { name?: string; transform?: unknown }[];
};


const DIRECTORY_SEPARATOR_REGEX = /\\/g;

const EMITTED_REGEX = /^virtual:/;


// Process-wide and shared with every copy of this package: one build can hold hosts of several copies,
// and a nested build (a worker bundle) must not dispose what the outer build is still using
let state = shared('vite', () => ({
        active: 0,
        builds: new WeakMap<object, Registry>(),
        contexts: new Map<string, SharedContext>(),
        // Virtual modules plugins emitted, by id, and the ids each compiled module (by identity) emitted
        emitted: new Map<string, string>(),
        emitters: new Map<string, string[]>(),
        // Build-mode compiles in flight, by identity: a concurrent compile of the same text awaits it
        pending: new Map<string, { hash: string; result: Promise<Compiled> }>(),
        // Per project (config path key): how many open instances compile against it
        projects: new Map<string, number>(),
        results: new Map<string, Cached>(),
        roots: new Set<string>(),
        // Build results kept on disk across builds, per group name and root (null: no cache directory)
        stores: new Map<string, Store | null>()
    }));


// Copied so a caller mutating its output never alters a kept result
const compiled = (output: Output | null, warnings: Warning[]): Compiled => {
    return { output: output && { ...output }, warnings };
};

// Records a compiled module's virtual modules, replacing the ones its previous compile emitted
const emit = (identity: string, modules: Iterable<[string, string]>): void => {
    retract(identity);

    let ids: string[] = [];

    for (let [id, code] of modules) {
        if (!EMITTED_REGEX.test(id)) {
            throw new Error(`@esportsplus/typescript: ${identity.split('\0')[0]}: emitted virtual module '${id}' must have an id starting with 'virtual:'`);
        }

        state.emitted.set(id, code);
        ids.push(id);
    }

    state.emitters.set(identity, ids);
};

// Case-folded on Windows: program file names and Vite ids disagree on drive-letter casing
const key = (fileName: string): string => {
    let id = normalize(fileName);

    return process.platform === 'win32' ? id.toLowerCase() : id;
};

const normalize = (fileName: string): string => {
    return fileName.replace(DIRECTORY_SEPARATOR_REGEX, '/');
};

// The shared context as plugins see it, reporting any use: a compile that read or wrote it depends
// on other modules' compiles, which no file hash captures, so its result is not kept across builds
const observe = (context: SharedContext, used: () => void): SharedContext => {
    return new Proxy(context, {
        get(target, property) {
            let value: unknown = Object(target)[property];

            used();

            return typeof value === 'function' ? value.bind(target) : value;
        }
    });
};

// Records that an instance compiles against `project`, until it releases it
const hold = (project: string): void => {
    let id = key(project);

    state.projects.set(id, (state.projects.get(id) ?? 0) + 1);
};

// Drops an instance's hold on `project`. Once no build is active, a project no instance holds closes,
// and once none is held every tsgo client closes, the parse client too: one left open keeps the
// process from exiting. Writes and tsgo shutdowns are left to finish after the state is released.
const release = (project: string | null): Promise<void> => {
    let id = project === null ? null : key(project),
        users = id === null ? 0 : (state.projects.get(id) ?? 1) - 1,
        writes: Promise<void>[] = [];

    if (id !== null) {
        if (users > 0) {
            state.projects.set(id, users);
        }
        else {
            state.projects.delete(id);
        }
    }

    if (state.active > 0) {
        return Promise.resolve();
    }

    if (project !== null && users === 0) {
        writes.push(languageService.dispose(project));
    }

    if (state.projects.size === 0) {
        writes.push(languageService.dispose());
    }

    for (let root of state.roots) {
        state.contexts.delete(root);
    }

    for (let store of state.stores.values()) {
        if (store) {
            writes.push(cache.flush(store));
        }
    }

    state.emitted.clear();
    state.emitters.clear();
    state.pending.clear();
    state.results.clear();
    state.roots.clear();
    state.stores.clear();

    return Promise.all(writes).then(() => undefined);
};


function retract(identity: string): void {
    let ids = state.emitters.get(identity);

    if (!ids) {
        return;
    }

    for (let i = 0, n = ids.length; i < n; i++) {
        state.emitted.delete(ids[i]);
    }

    state.emitters.delete(identity);
}


export type { Compiled, Group, Host, Registry };
export { compiled, emit, EMITTED_REGEX, hold, key, normalize, observe, release, state };
