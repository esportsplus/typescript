import { afterEach, beforeEach, vi } from 'vitest';
import { scratch } from '../scratch';

import fs from 'fs';
import os from 'os';
import path from 'path';


type FixtureOptions = {
    compilerOptions?: Record<string, unknown>;
    sources?: Record<string, string>;
    tsconfig?: Record<string, unknown>;
};


const BACKSLASH_REGEX = /\\/g;

const MARKER_PLUGIN = 'export default { transform: () => ({ prepend: ["export const __TRANSFORMED__ = 42;"] }) };';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');


function collect(dir: string, base: string, results: string[]): void {
    let entries = fs.readdirSync(dir, { withFileTypes: true });

    for (let i = 0, n = entries.length; i < n; i++) {
        let entry = entries[i],
            full = path.join(dir, entry.name);

        if (entry.isDirectory()) {
            collect(full, base, results);
        }
        else {
            results.push(path.relative(base, full).replace(BACKSLASH_REGEX, '/'));
        }
    }
}


const captureErrors = (): string[] => {
    let errors: string[] = [];

    vi.spyOn(console, 'error').mockImplementation((msg?: unknown) => { errors.push(String(msg)); });

    return errors;
};

const createFixture = (dir: string, options: FixtureOptions = {}): string => {
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, 'tsconfig.base.json'), path.join(dir, 'tsconfig.base.json'));
    fs.copyFileSync(path.join(REPO_ROOT, 'tsconfig.package.json'), path.join(dir, 'tsconfig.package.json'));

    let tsconfigPath = path.join(dir, 'tsconfig.json'),
        tsconfig = options.tsconfig ?? { compilerOptions: options.compilerOptions ?? {}, extends: './tsconfig.package.json' };

    fs.writeFileSync(tsconfigPath, JSON.stringify(tsconfig));

    let sources = options.sources ?? {},
        entries = Object.entries(sources);

    for (let i = 0, n = entries.length; i < n; i++) {
        let [relativePath, content] = entries[i],
            target = path.join(dir, 'src', relativePath);

        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
    }

    return tsconfigPath;
};

// Without a node_modules link, so a fixture writing its own dependencies stays out of the repo's
const createFixtureDir = (prefix: string): string => scratch(prefix).dir;

const hasPrefixedError = (errors: string[], needle: string): boolean => {
    return errors.some((line) => line.includes('@esportsplus/typescript') && line.includes(needle));
};

const mockExit = (exits: number[], label: string): void => {
    vi.spyOn(process, 'exit').mockImplementation(((code?: number): never => {
        exits.push(code ?? 0);

        throw new Error(`@esportsplus/typescript: ${label}: process.exit(${code ?? 0})`);
    }) as typeof process.exit);
};

const snapshotTree = (dir: string): string[] => {
    let results: string[] = [];

    collect(dir, dir, results);

    return results.sort();
};

// A fresh directory under the OS temp dir for each test of the calling suite
const useTmpDir = (prefix: string): () => string => {
    let dir = '';

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    });

    afterEach(() => {
        // Windows holds a directory until a lint killed inside it has fully exited
        fs.rmSync(dir, { force: true, maxRetries: 10, recursive: true, retryDelay: 50 });
    });

    return () => dir;
};


export {
    captureErrors,
    createFixture,
    createFixtureDir,
    hasPrefixedError,
    MARKER_PLUGIN,
    mockExit,
    snapshotTree,
    useTmpDir
};
