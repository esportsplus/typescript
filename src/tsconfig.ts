import * as fs from 'node:fs';
import * as path from 'node:path';

import { stripJsonc } from './jsonc';


const JSON_REGEX = /\.json$/;


// Recursive merge with child (override) winning per key. Plain objects merge
// deeply so a package can set `tsc-guard.channels.exceptions.report` without
// restating the rest; scalars and arrays are replaced outright.
function deepMerge(base: unknown, override: unknown): unknown {
    if (!isPlainObject(base) || !isPlainObject(override)) {
        return override;
    }

    let result: Record<string, unknown> = { ...base };

    for (let key of Object.keys(override)) {
        result[key] = key in result
            ? deepMerge(result[key], override[key])
            : override[key];
    }

    return result;
}

function extendsTarget(specifier: unknown, fromDir: string): string | null {
    if (typeof specifier !== 'string') {
        return null;
    }

    if (specifier.startsWith('.')) {
        let resolved = path.resolve(fromDir, specifier);

        if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
            return resolved;
        }

        if (fs.existsSync(resolved + '.json')) {
            return resolved + '.json';
        }

        let nested = path.join(resolved, 'tsconfig.json');

        return fs.existsSync(nested) ? nested : null;
    }

    let parts = specifier.split('/'),
        length = specifier.startsWith('@') ? 2 : 1,
        root = packageDirectory(parts.slice(0, length).join('/'), fromDir),
        subpath = parts.slice(length).join('/');

    if (!root) {
        return null;
    }

    let target: string;

    if (subpath) {
        target = path.join(root, JSON_REGEX.test(subpath) ? subpath : subpath + '.json');
    }
    else {
        let field: unknown;

        try {
            field = (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Record<string, unknown>)['tsconfig'];
        }
        catch {
            field = undefined;
        }

        target = path.join(root, typeof field === 'string' ? field : 'tsconfig.json');
    }

    return JSON_REGEX.test(target) && fs.existsSync(target) && fs.statSync(target).isFile() ? target : null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The package's directory in the nearest node_modules above `fromDir`, as TypeScript looks it up
function packageDirectory(name: string, fromDir: string): string | null {
    for (let directory = fromDir; ; ) {
        let candidate = path.join(directory, 'node_modules', name);

        if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
            return candidate;
        }

        let parent = path.dirname(directory);

        if (parent === directory) {
            return null;
        }

        directory = parent;
    }
}

function walkExtends<T>(
    tsconfigPath: string,
    fold: (config: Record<string, unknown>, inherited: T | undefined, file: string) => T | undefined,
): T | undefined {
    let seen = new Set<string>();

    function read(configPath: string, inherited: T | undefined): T | undefined {
        let id = path.resolve(configPath);

        if (seen.has(id)) {
            return inherited;
        }

        seen.add(id);

        let config: Record<string, unknown>;

        try {
            config = JSON.parse(stripJsonc(fs.readFileSync(id, 'utf8'))) as Record<string, unknown>;
        }
        catch {
            return inherited;
        }

        if (config.extends !== undefined) {
            let bases = Array.isArray(config.extends) ? config.extends : [config.extends];

            for (let base of bases) {
                let target = extendsTarget(base, path.dirname(id));

                if (target) {
                    inherited = read(target, inherited);
                }
            }
        }

        return fold(config, inherited, id);
    }

    return read(tsconfigPath, undefined);
}


// Every config the tsconfig's `extends` chain reads, bases first
const configFiles = (tsconfigPath: string): string[] =>
    walkExtends<string[]>(tsconfigPath, (_config, inherited, file) => [...(inherited ?? []), file]) ?? [];

const readPlugins = (tsconfigPath: string): ReadonlyArray<unknown> | undefined =>
    walkExtends(tsconfigPath, (config, inherited) => {
        let compilerOptions = config['compilerOptions'],
            plugins = isPlainObject(compilerOptions)
                ? compilerOptions['plugins']
                : undefined;
        return Array.isArray(plugins) ? plugins : inherited;
    });

// Resolve the analyze config from the top-level `tsc-guard` key, deep-merged down
// the `extends` chain (base first, each extending config overriding). Unlike the
// `plugins` array — which `extends` replaces wholesale — this lets a shared base
// carry the defaults and a package tweak a single channel key. Undefined when no
// config in the chain declares `tsc-guard` (analyze stays inert).
const readGuardConfig = (tsconfigPath: string): Record<string, unknown> | undefined =>
    walkExtends(tsconfigPath, (config, inherited) => {
        let own = config['tsc-guard'];
        if (!isPlainObject(own)) {
            return inherited;
        }

        return inherited === undefined
            ? own
            : deepMerge(inherited, own) as Record<string, unknown>;
    });


export { configFiles, readGuardConfig, readPlugins };
