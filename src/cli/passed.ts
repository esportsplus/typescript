import { configFiles } from '../tsconfig';
import { createHash } from 'crypto';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

import cache from '../cache';
import fs from 'fs';
import path from 'path';


// What every check of one build reads: the files its program holds and the configs they compile under
type Inputs = {
    digest: string;
    files: string[];
    root: string;
    // When the build started: a file changed since may not be the text the check read
    started: number;
    tsconfig: string;
};

type Passed = {
    // Records that the check passed on these inputs, printing `output`
    keep: (output: string) => void;
    // What the check printed when it last passed on these inputs; undefined when it has not
    output: string | undefined;
};


let require = createRequire(import.meta.url);


function digest(files: readonly string[]): string {
    let hash = createHash('sha256');

    for (let i = 0, n = files.length; i < n; i++) {
        hash.update(`${files[i]}\0`);
        hash.update(cache.read(files[i]) ?? '\0missing');
        hash.update('\0');
    }

    return hash.digest('hex');
}

// The nearest package.json above each file: its `type` and `exports` decide how the file is resolved
function manifests(files: readonly string[]): string[] {
    let found = new Set<string>(),
        seen = new Set<string>();

    for (let i = 0, n = files.length; i < n; i++) {
        for (let directory = path.dirname(files[i]); !seen.has(directory); directory = path.dirname(directory)) {
            let manifest = path.join(directory, 'package.json');

            seen.add(directory);

            if (fs.existsSync(manifest)) {
                found.add(manifest);
                break;
            }
        }
    }

    return [...found].sort();
}

function unchanged(file: string, started: number): boolean {
    let stat = fs.statSync(file, { throwIfNoEntry: false });

    return stat === undefined || stat.mtimeMs < started;
}

// This package's build and the tools the checks run
function versions(): string {
    let self = fileURLToPath(import.meta.url);

    return [
        cache.read(path.join(path.dirname(self), '..', '..', 'package.json'))?.toString('utf8') ?? '',
        fs.statSync(self).mtimeMs,
        ...['oxlint', 'oxlint-tsgolint', 'typescript'].map((name) => cache.read(require.resolve(`${name}/package.json`))?.toString('utf8') ?? '')
    ].join('\0');
}


const inputs = (tsconfig: string, names: readonly string[], started: number): Inputs => {
    let root = path.dirname(path.resolve(tsconfig)),
        lock = cache.lockfile(root),
        sources = names.filter((name) => path.isAbsolute(name)).sort(),
        files = [...configFiles(tsconfig), ...(lock ? [lock] : []), ...manifests(sources), ...sources];

    // The names too: a library file tsgo holds itself has no path to read
    return { digest: `${versions()}\0${names.join('\0')}\0${digest(files)}`, files, root, started, tsconfig: path.resolve(tsconfig) };
};

// The last pass of `check` over a build's inputs, the files only it reads and the settings it runs with,
// kept as its key on a line above what it printed; null without a cache. `ESPORTSPLUS_CHECK_CACHE=0` disables it.
const open = (check: string, { digest: shared, files, root, started, tsconfig }: Inputs, extra: string[] = [], settings: string[] = []): Passed | null => {
    let directory = process.env.ESPORTSPLUS_CHECK_CACHE === '0' ? null : cache.directory(root, 'checks');

    if (directory === null) {
        return null;
    }

    let file = path.join(directory, createHash('sha1').update(`${check}\0${tsconfig}`).digest('hex')),
        head = createHash('sha256').update(`${shared}\0${digest(extra)}\0${JSON.stringify(settings)}`).digest('hex') + '\n',
        stored = cache.read(file)?.toString('utf8');

    return {
        keep: (output) => {
            if ([...files, ...extra].every((name) => unchanged(name, started))) {
                cache.write(file, head + output);
            }
        },
        output: stored?.startsWith(head) ? stored.slice(head.length) : undefined
    };
};


export default { inputs, open };
export type { Inputs };
