import type { Group, Host, Registry } from './state';


// Whether a foreign plugin transforms modules between two hosts, so the second is given code the
// first did not produce and the two must compile separately
function interposed(registry: Registry, from: number, to: number, entries: Set<object | null>): boolean {
    for (let i = from + 1; i < to; i++) {
        let plugin = registry.plugins[i];

        if (!entries.has(plugin) && plugin.transform) {
            return true;
        }
    }

    return false;
}


// Runs of adjacent hosts of one project with no foreign transform between them. A wrapped host ends
// its run and compiles for it, so its wrapper's work wraps the compile; otherwise the first does.
const partition = (registry: Registry): Map<Host, Group> => {
    let entries = new Set(registry.hosts.map((host) => host.entry)),
        groups = new Map<Host, Group>(),
        hosts = [...registry.hosts].sort((a, b) => a.index - b.index),
        run: Host[] = [],
        close = () => {
            if (run.length === 0) {
                return;
            }

            let last = run[run.length - 1],
                group: Group = {
                    deferred: new Map(),
                    executor: last.wrapped ? last : run[0],
                    handled: new Map(),
                    members: run,
                    name: run.map((host) => host.name).join('+')
                };

            for (let i = 0, n = run.length; i < n; i++) {
                groups.set(run[i], group);
            }

            run = [];
        };

    for (let i = 0, n = hosts.length; i < n; i++) {
        let host = hosts[i],
            previous = run[run.length - 1];

        if (
            previous &&
            (previous.wrapped || previous.root !== host.root || previous.tsconfig !== host.tsconfig || interposed(registry, previous.index, host.index, entries))
        ) {
            close();
        }

        run.push(host);
    }

    close();

    return groups;
};

// Removes and returns the first queued entry matching `hash`
const take = <T extends { hash: string } | string>(queue: Map<string, T[]>, file: string, digest: string): T | undefined => {
    let entries = queue.get(file);

    if (!entries) {
        return undefined;
    }

    for (let i = 0, n = entries.length; i < n; i++) {
        let entry = entries[i];

        if ((typeof entry === 'string' ? entry : entry.hash) === digest) {
            entries.splice(i, 1);

            if (entries.length === 0) {
                queue.delete(file);
            }

            return entry;
        }
    }

    return undefined;
};


export { partition, take };
