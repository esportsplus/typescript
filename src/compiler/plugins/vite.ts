import type { Compiled, Group, Host, Registry } from './vite/state';
import type { CoordinatorResult } from '../coordinator';
import type { Plugin } from '../types';
import type { ResolvedConfig } from 'vite';
import type { SourceMapV3 } from '../sourcemap';
import type { Store } from './cache';
import { compiled, emit, EMITTED_REGEX, hold, key, normalize, observe, release, state } from './vite/state';
import { dirname } from 'node:path';
import { hash } from 'node:crypto';
import { partition, take } from './vite/groups';
import { report } from './vite/report';

import cache from './cache';
import coordinator from '../coordinator';
import languageService from '../language-service';
import sourcemap from '../sourcemap';


// The part of Vite's HmrContext this plugin reads, declared structurally so hosts' emitted
// declarations never have to name Vite's types; generic so it stays assignable to the real hook
type HotUpdate<M> = {
    file: string;
    modules: M[];
    server: {
        moduleGraph: {
            getModuleById?(id: string): M | undefined;
            getModulesByFile(file: string): Set<M> | undefined;
            invalidateModule(module: M, seen: Set<M>, timestamp: number, isHmr: boolean): void;
        };
    };
    timestamp: number;
};

// Declared here, not imported: hosts' emitted declarations inline it rather than name a module outside the package's exports
type Output = {
    code: string;
    map: SourceMapV3;
};

type VitePlugin = {
    buildEnd: () => void;
    buildStart: () => void;
    closeBundle: () => Promise<void> | undefined;
    closeWatcher: () => Promise<void>;
    configResolved: (config: unknown) => void;
    enforce: 'pre';
    handleHotUpdate: <M>(ctx: HotUpdate<M>) => M[] | undefined;
    load: {
        filter: { id: RegExp };
        handler: (id: string) => string | null;
    };
    name: string;
    renderChunk: (code: string, chunk: { fileName: string }) => null;
    resolveId: {
        filter: { id: RegExp };
        handler: (id: string) => string | null;
    };
    transform: {
        filter: { id: { exclude: RegExp[]; include: RegExp } };
        handler: (this: unknown, code: string, id: string) => Promise<Output | null>;
    };
    watchChange: (id: string) => void;
};

type VitePluginOptions = {
    name: string;
    onWatchChange?: () => void;
    plugins: Plugin[];
    // Text only a compile-only runtime stub contains: compiled output never calls the stub, so a
    // chunk that still holds one has a module that reached the API without being compiled
    uncompiled?: string[];
};


const FILE_REGEX = /\.[cm]?[tj]sx?$/;

const LOADED_REGEX = /^\0virtual:/;

const NODE_MODULES_REGEX = /node_modules/;

const VIRTUAL_REGEX = /^\0/;


export default ({ name, onWatchChange, plugins, uncompiled = [] }: VitePluginOptions) => {
    return ({ root }: { root?: string } = {}): VitePlugin => {
        // dependency file -> ids whose last compile relied on it, and the reverse
        let building = false,
            // The project this instance compiles against, held until it closes
            claimed: string | null = null,
            dependents = new Map<string, Set<string>>(),
            registry: Registry | null = null,
            relied = new Map<string, string[]>(),
            self: Host = { entry: null, index: -1, name, plugins, root: '', tsconfig: null, wrapped: false },
            // A host Vite does not list (configured by hand) compiles alone
            alone: Group = { deferred: new Map(), executor: self, handled: new Map(), members: [self], name },
            tsconfig: string | null = null,
            // Whether a compile found no tsconfig and warned that nothing compiles
            unconfigured = false,
            viteConfig: string | null = null;

        let group = (): Group => {
            if (!registry) {
                return alone;
            }

            registry.groups ??= partition(registry);

            return registry.groups.get(self) ?? alone;
        };

        // The group's kept results, opened by its first compile of a build; null without a cache
        let persisted = (members: Group, configPath: string | null): Store | null => {
            let address = `${members.name}\0${root || ''}`,
                store = state.stores.get(address);

            if (store === undefined) {
                let directory = root || process.cwd(),
                    names: string[] = [];

                for (let i = 0, n = members.members.length; i < n; i++) {
                    let host = members.members[i];

                    for (let j = 0, m = host.plugins.length; j < m; j++) {
                        names.push(`${host.name}:${host.plugins[j].name ?? ''}:${JSON.stringify(host.plugins[j].patterns ?? null)}`);
                    }
                }

                store = cache.open(directory, members.name, cache.identity(members.name, names, directory, configPath, cache.version(), viteConfig));
                state.stores.set(address, store);
            }

            return store;
        };

        let track = (id: string, dependencies: string[]) => {
            let previous = relied.get(id);

            if (previous) {
                for (let i = 0, n = previous.length; i < n; i++) {
                    dependents.get(previous[i])?.delete(id);
                }
            }

            let keys: string[] = [];

            for (let i = 0, n = dependencies.length; i < n; i++) {
                let dependency = key(dependencies[i]),
                    ids = dependents.get(dependency);

                if (!ids) {
                    ids = new Set();
                    dependents.set(dependency, ids);
                }

                ids.add(id);
                keys.push(dependency);
            }

            relied.set(id, keys);
        };

        // Drops this instance's hold on its project; the last instance holding one closes it
        let unclaim = (): Promise<void> => {
            let project = claimed;

            claimed = null;

            return release(project);
        };

        // Compiles `id` with the plugins of `included` (this host and those whose compile it runs)
        let compile = async (code: string, id: string, included: Host[], digest: string, members: Group): Promise<Compiled> => {
            let applied: Plugin[] = [],
                names: string[] = [];

            for (let i = 0, n = included.length; i < n; i++) {
                applied.push(...included[i].plugins);
                names.push(included[i].name);
            }

            if (!coordinator.accepts(applied, code)) {
                return { output: null, warnings: [] };
            }

            // Hosts compiling alike share results, whichever factory created them
            let identity = `${names.join('+')}\0${root || ''}\0${key(id)}`;

            if (!building) {
                return run(code, id, applied, names, identity, digest, members);
            }

            let found = state.results.get(identity),
                inflight = state.pending.get(identity);

            // A failed compile in flight leaves nothing behind, and this one compiles anew
            if (!found && inflight?.hash === digest) {
                await inflight.result.catch(() => undefined);
                found = state.results.get(identity);
            }

            if (found?.hash === digest) {
                emit(identity, found.modules);
                track(id, found.dependencies);

                return compiled(found.output, found.warnings);
            }

            let flight = { hash: digest, result: run(code, id, applied, names, identity, digest, members) };

            state.pending.set(identity, flight);

            try {
                return await flight.result;
            }
            finally {
                if (state.pending.get(identity) === flight) {
                    state.pending.delete(identity);
                }
            }
        };

        // Compiles `id` against the program, or reuses its compile kept from an earlier build
        let run = async (code: string, id: string, applied: Plugin[], names: string[], identity: string, digest: string, members: Group): Promise<Compiled> => {
            let normalizedId = normalize(id),
                configPath = tsconfig ?? languageService.findConfig(root || '');

            // Without a project there is no program to compile against
            if (configPath === null) {
                let warnings = unconfigured ? [] : [{ message: `@esportsplus/typescript: ${name}: no tsconfig.json found from '${root || process.cwd()}', so no file is compiled` }];

                unconfigured = true;

                return { output: null, warnings };
            }

            if (claimed === null) {
                claimed = configPath;
                hold(configPath);
            }

            let store = building ? persisted(members, configPath) : null,
                entry = `${names.join('+')}\0${key(id)}`,
                kept = store && cache.lookup(store, entry, digest);

            if (kept) {
                let dependencies = kept.dependencies.map(([file]) => file);

                languageService.stage(configPath, normalizedId, code);
                emit(identity, kept.modules);
                state.results.set(identity, { dependencies, hash: digest, modules: kept.modules, output: kept.output, warnings: kept.warnings });
                track(id, dependencies);

                return compiled(kept.output, kept.warnings);
            }

            // Dependencies linked from outside node_modules (link:, workspaces) are not project files
            if (!(await languageService.contains(configPath, normalizedId, code))) {
                return { output: null, warnings: [] };
            }

            let scope = root || '',
                ctx = state.contexts.get(scope);

            if (!ctx) {
                ctx = new Map();
                state.contexts.set(scope, ctx);
            }

            let isolated = true,
                lease = await languageService.update(configPath, normalizedId, code),
                result: CoordinatorResult;

            // Errors propagate: a file a plugin cannot compile must fail the build, never ship as-is
            try {
                let sourceFile = await lease.program.getSourceFile(normalizedId) ?? await languageService.parse(normalizedId, code);

                result = await coordinator.transform(
                    applied,
                    code,
                    sourceFile,
                    { checker: lease.checker, program: lease.program },
                    scope,
                    store ? observe(ctx, () => { isolated = false; }) : ctx
                );
            }
            finally {
                lease.release();
            }

            let modules = [...result.modules],
                output: Output | null = result.changed
                    ? { code: result.code, map: sourcemap.toSourceMapV3(result.map, result.code, code, normalizedId) }
                    : null;

            emit(identity, modules);
            track(id, result.dependencies);

            if (building) {
                state.results.set(identity, { dependencies: result.dependencies, hash: digest, modules, output, warnings: result.warnings });
            }

            if (store && isolated) {
                cache.record(store, entry, digest, result.dependencies, output, result.modules, result.warnings);
            }

            return compiled(output, result.warnings);
        };

        let transform: VitePlugin['transform'] = {
            // Rolldown applies this natively, so assets, styles, dependencies and virtual modules
            // never call into JavaScript
            filter: { id: { exclude: [NODE_MODULES_REGEX, VIRTUAL_REGEX], include: FILE_REGEX } },
            async handler(this: unknown, code: string, id: string) {
                // The filter again, for a host that does not apply it
                if (!FILE_REGEX.test(id) || NODE_MODULES_REGEX.test(id) || VIRTUAL_REGEX.test(id)) {
                    return null;
                }

                let members = group(),
                    digest = hash('sha1', code),
                    file = key(id),
                    { executor } = members;

                if (executor !== self) {
                    let position = members.members.indexOf(self);

                    // Left to the executor later in plugin order, which is given this same code
                    if (position < members.members.indexOf(executor)) {
                        if (coordinator.accepts(plugins, code)) {
                            let queue = members.deferred.get(file) ?? [],
                                waiting = queue.find((entry) => entry.hash === digest && !entry.hosts.has(self));

                            if (waiting) {
                                waiting.hosts.add(self);
                            }
                            else {
                                queue.push({ hash: digest, hosts: new Set([self]) });
                                members.deferred.set(file, queue);
                            }
                        }

                        return null;
                    }

                    // Compiled by the executor before this host, which is given its output
                    if (take(members.handled, file, digest) !== undefined) {
                        return null;
                    }

                    let { output, warnings } = await compile(code, id, [self], digest, alone);

                    report(this, code, id, warnings);

                    return output;
                }

                let at = members.members.indexOf(self),
                    before = take(members.deferred, file, digest),
                    included = members.members.filter((host, i) => i >= at || before?.hosts.has(host)),
                    { output, warnings } = await compile(code, id, included, digest, members);

                // The executor reports for the group: the hosts before it returned nothing for this file
                report(this, code, id, warnings);

                if (at < members.members.length - 1) {
                    let queue = members.handled.get(file) ?? [];

                    queue.push(hash('sha1', output?.code ?? code));
                    members.handled.set(file, queue);
                }

                return output;
            }
        };

        return {
            // A host before a wrapped executor returns nothing for the files it leaves to it; one the
            // executor never compiled would ship uncompiled, so the build fails instead
            buildEnd() {
                let members = group();

                if (members.executor !== self || members.deferred.size === 0) {
                    return;
                }

                let files = [...members.deferred.keys()];

                members.deferred.clear();

                throw new Error(
                    `@esportsplus/typescript: ${name}: ${files.length} file(s) left by ${members.members.filter((host) => host !== self).map((host) => host.name).join(', ')} ` +
                    `to this host's compile were never compiled by it (its wrapper skipped them), e.g. ${files[0]}`
                );
            },
            buildStart() {
                if (building) {
                    state.active++;
                }
            },
            // Rolldown closes a nested build before the outer one, so only the last to close releases
            closeBundle() {
                if (state.active > 0) {
                    state.active--;
                }

                return unclaim();
            },
            closeWatcher() {
                return unclaim();
            },
            configResolved(config: unknown) {
                let resolved = config as ResolvedConfig;

                building = resolved.command === 'build';
                root ??= resolved.configFile ? dirname(resolved.configFile) : resolved.root;
                tsconfig = languageService.findConfig(root);
                viteConfig = resolved.configFile || null;
                state.roots.add(root || '');

                let listed = (resolved.plugins ?? []) as Registry['plugins'];

                if (listed.length === 0) {
                    return;
                }

                registry = state.builds.get(resolved) ?? null;

                if (!registry) {
                    registry = { groups: null, hosts: [], plugins: listed };
                    state.builds.set(resolved, registry);
                }

                let claimed = new Set(registry.hosts.map((host) => host.entry)),
                    index = listed.findIndex((plugin) => plugin.name === `${name}/compiler/vite` && !claimed.has(plugin));

                if (index === -1) {
                    registry = null;
                    return;
                }

                self.entry = listed[index];
                self.index = index;
                self.root = root || '';
                self.tsconfig = tsconfig;
                self.wrapped = listed[index].transform !== transform;
                registry.groups = null;
                registry.hosts.push(self);
            },
            enforce: 'pre',
            // A compile can depend on declarations in other modules (a reactive binding it reads, a barrel
            // it imports a compiled API through), but Vite only re-transforms the file that changed
            handleHotUpdate<M>({ file, modules, server, timestamp }: HotUpdate<M>) {
                let ids = dependents.get(key(file)),
                    result = [...modules],
                    seen = new Set(modules),
                    suffix = `\0${root || ''}\0${key(file)}`,
                    invalidate = (module: M | undefined) => {
                        if (module && !seen.has(module)) {
                            seen.add(module);
                            server.moduleGraph.invalidateModule(module, new Set(), timestamp, true);
                            result.push(module);
                        }
                    };

                for (let [identity, emittedIds] of state.emitters) {
                    if (!identity.endsWith(suffix)) {
                        continue;
                    }

                    for (let i = 0, n = emittedIds.length; i < n; i++) {
                        invalidate(server.moduleGraph.getModuleById?.(`\0${emittedIds[i]}`));
                    }
                }

                for (let id of ids ?? []) {
                    for (let module of server.moduleGraph.getModulesByFile(id) ?? []) {
                        invalidate(module);
                    }
                }

                return result.length > modules.length ? result : undefined;
            },
            load: {
                filter: { id: LOADED_REGEX },
                handler(id: string) {
                    return state.emitted.get(id.slice(1)) ?? null;
                }
            },
            name: `${name}/compiler/vite`,
            renderChunk(code: string, chunk: { fileName: string }) {
                for (let i = 0, n = uncompiled.length; i < n; i++) {
                    if (code.includes(uncompiled[i])) {
                        throw new Error(
                            `@esportsplus/typescript: ${name}: chunk '${chunk.fileName}' contains a runtime stub that only exists uncompiled; a module in it ` +
                            'uses a compile-time API without being compiled (for example a dependency that ships uncompiled code)'
                        );
                    }
                }

                return null;
            },
            resolveId: {
                filter: { id: EMITTED_REGEX },
                handler(id: string) {
                    return state.emitted.has(id) ? `\0${id}` : null;
                }
            },
            transform,
            // Only what the change can affect is dropped: the module itself, every module compiled
            // against it, the virtual modules they emitted, and the `shared` entries keyed by their paths
            watchChange(id: string) {
                if (!FILE_REGEX.test(id)) {
                    return;
                }

                onWatchChange?.();

                let changed = key(id),
                    ctx = state.contexts.get(root || ''),
                    stale = [id, ...(dependents.get(changed) ?? [])],
                    suffixes: string[] = [];

                for (let i = 0, n = stale.length; i < n; i++) {
                    ctx?.delete(normalize(stale[i]));
                    suffixes.push(`\0${key(stale[i])}`);
                }

                let drop = (identity: string): boolean => suffixes.some((suffix) => identity.endsWith(`\0${root || ''}${suffix}`));

                for (let [identity, entry] of state.results) {
                    if (drop(identity) || entry.dependencies.some((dependency) => key(dependency) === changed)) {
                        state.results.delete(identity);
                    }
                }

                for (let identity of state.emitters.keys()) {
                    if (drop(identity)) {
                        for (let emittedId of state.emitters.get(identity)!) {
                            state.emitted.delete(emittedId);
                        }
                    }
                }

                for (let store of state.stores.values()) {
                    if (store) {
                        cache.forget(store, suffixes);
                    }
                }

                languageService.invalidate(tsconfig ?? '', id);
            }
        };
    };
};
