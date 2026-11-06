import fs from 'fs';
import path from 'path';
import { stripJsonc } from './jsonc';


// Checked in this order: the repo-only overrides file first, so a project that also holds a published
// `oxlintrc.json` (as this package does) lints with its overrides
const CONFIGS = ['oxlintrc.local.json', '.oxlintrc.json', 'oxlintrc.json'];


function isString(value: unknown): value is string {
    // oxlint-disable-next-line standards/no-runtime-typeof -- decodes a parsed config at its I/O boundary
    return typeof value === 'string';
}

// An unreadable config reads as empty: oxlint reports it when it runs
function parse(file: string): unknown {
    try {
        return JSON.parse(stripJsonc(fs.readFileSync(file, 'utf8')));
    }
    catch (_error) {
        return undefined;
    }
}

function property(config: unknown, key: string): unknown {
    return config instanceof Object ? Object.getOwnPropertyDescriptor(config, key)?.value : undefined;
}


// The config files the lint looks for in `root`, in lookup order
const candidates = (root: string): string[] => CONFIGS.map((name) => path.join(root, name));

// Every config `file` reads, by real path: itself, then the bases of its `extends` that `follow` admits,
// transitively. A missing file reads nothing
const chain = (file: string, follow: (base: string) => boolean): Map<string, unknown> => {
    let configs = new Map<string, unknown>(),
        queue = [file];

    while (queue.length > 0) {
        let next = queue.pop()!;

        if (!fs.existsSync(next)) {
            continue;
        }

        let real = fs.realpathSync(next);

        if (configs.has(real)) {
            continue;
        }

        let config = parse(real);

        configs.set(real, config);

        for (let base of [property(config, 'extends') ?? []].flat().filter(isString)) {
            let target = path.resolve(path.dirname(real), base);

            if (follow(target)) {
                queue.push(target);
            }
        }
    }

    return configs;
};

// The config the lint uses for the project in `root`, or undefined when it has none of its own
const find = (root: string): string | undefined => candidates(root).find((file) => fs.existsSync(file));

// The specifiers a config's `jsPlugins` load, given as a string or as `{ name, specifier }`
const plugins = (config: unknown): string[] => {
    let entries: unknown = property(config, 'jsPlugins');

    return [entries ?? []].flat()
        .map((entry: unknown) => (isString(entry) ? entry : property(entry, 'specifier')))
        .filter(isString);
};


export default { candidates, chain, find, plugins };
