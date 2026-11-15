import { CHILDREN, flatten, OUTPUT_ENV, ROOT_ENV } from './v8';
import { createHash } from 'crypto';
import { createVitest } from 'vitest/node';
import { fileURLToPath, pathToFileURL } from 'url';

import cache from '../cache';
import fs from 'fs';
import os from 'os';
import path from 'path';

import type { Coverage, Executed } from './types';
import type { Reporter, TestCase, TestSpecification } from 'vitest/node';
import type { Plugin } from 'vite';
import type { ScriptCoverage } from './v8';
// Its `UserConfig.test` augmentation types the plugin's `config.test`
import type {} from 'vitest/config';


type Collected = {
    cached: number;
    executed: Executed[];
    files: string[];
};

type Entry = {
    key: string;
    sources: Record<string, string>;
    tests: Executed[];
};

type Options = {
    // Where per-file results persist between runs; null reruns everything
    cache: string | null;
    dynamic: boolean;
    filters: string[];
    root: string;
};


const CHILD_PREFIX = 'child:';

const EXTENSION = path.extname(fileURLToPath(import.meta.url));

const SETUP = fileURLToPath(new URL(`./setup${EXTENSION}`, import.meta.url));

// What shapes the collected ranges; analysis reruns every time, so it stays out of the key
const COLLECTOR = [SETUP, ...['collector', 'v8'].map((name) => fileURLToPath(new URL(`./${name}${EXTENSION}`, import.meta.url)))];


function absorb(output: string, root: string, results: Map<string, Executed>): void {
    for (let name of fs.readdirSync(output)) {
        if (!name.endsWith('.jsonl')) {
            continue;
        }

        // A nested vitest run inheriting the output env writes records for tests this reporter never saw
        for (let line of fs.readFileSync(path.join(output, name), 'utf8').split('\n')) {
            let record: unknown = line ? JSON.parse(line) : null;

            if (!isRecord(record)) {
                continue;
            }

            let test = results.get(record.id);

            if (test) {
                merge(test.scripts, record.scripts);
            }
        }
    }

    let children = path.join(output, CHILDREN);

    for (let test of results.values()) {
        let dir = path.join(children, test.id);

        if (!fs.existsSync(dir)) {
            continue;
        }

        for (let name of fs.readdirSync(dir)) {
            merge(test.scripts, flatten(childCoverage(fs.readFileSync(path.join(dir, name), 'utf8')), root, CHILD_PREFIX));
        }
    }
}

// A subprocess killed while exiting leaves its coverage file cut short; it adds nothing rather than failing the audit
function childCoverage(text: string): ScriptCoverage[] {
    try {
        let parsed: unknown = JSON.parse(text);

        return isChildCoverage(parsed) ? parsed.result : [];
    }
    catch {
        return [];
    }
}

function entryFile(dir: string, file: string): string {
    return path.join(dir, hash(file) + '.json');
}

function hash(text: Buffer | string): string {
    return createHash('sha1').update(text).digest('hex');
}

// Each in-process script reads as its own file; a subprocess's carries a prefix in front of the url
function hashSource(script: string, hashes: Map<string, string | null>): string | null {
    let url = script.startsWith(CHILD_PREFIX) ? script.slice(CHILD_PREFIX.length) : script,
        known = hashes.get(url);

    if (known !== undefined) {
        return known;
    }

    let content = cache.read(fileURLToPath(url)),
        value = content && hash(content);

    hashes.set(url, value);

    return value;
}

function inject(output: string, root: string): Plugin {
    return {
        config(config) {
            let test = (config.test ??= {});

            test.env = { ...test.env, [OUTPUT_ENV]: output, [ROOT_ENV]: root };
            test.sequence = { ...test.sequence, hooks: 'stack' };
            test.setupFiles = [...[test.setupFiles ?? []].flat(), SETUP];
        },
        name: 'esportsplus-test-audit'
    };
}

function isChildCoverage(value: unknown): value is { result: ScriptCoverage[] } {
    return typeof value === 'object' && value !== null && 'result' in value && Array.isArray(value.result);
}

function isEntry(value: unknown): value is Entry {
    return typeof value === 'object' && value !== null && 'key' in value && 'sources' in value && 'tests' in value && Array.isArray(value.tests);
}

function isRecord(value: unknown): value is { id: string; scripts: Coverage } {
    return typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string' && 'scripts' in value;
}

// The vitest config this run resolved shapes every file's results as much as the lockfile does
function keyOf(file: string, root: string, config: string | undefined): string {
    return hash([file, cache.lockfile(root), config ?? '', ...COLLECTOR].map((name) => hash(String(cache.read(name)))).join('\0'));
}

// The file's tests from the last run, while neither it nor any script its tests ran has changed since
function load(dir: string | null, file: string, key: string, hashes: Map<string, string | null>): Executed[] | null {
    let content = dir && cache.read(entryFile(dir, file)),
        entry: unknown = content ? JSON.parse(content.toString('utf8')) : null;

    if (!isEntry(entry) || entry.key !== key) {
        return null;
    }

    for (let [script, value] of Object.entries(entry.sources)) {
        if (hashSource(script, hashes) !== value) {
            return null;
        }
    }

    return entry.tests;
}

function merge(into: Coverage, from: Coverage): void {
    for (let [script, processes] of Object.entries(from)) {
        (into[script] ??= []).push(...processes);
    }
}

// A test file's own code is no coverage to keep, and a script gone after the run (a temporary fixture
// written under the root) names nothing anyone can keep either
function prune(results: Map<string, Executed>, files: ReadonlyArray<string>, hashes: Map<string, string | null>): void {
    let tests = new Set(files.map((file) => pathToFileURL(file).href.toLowerCase()));

    for (let test of results.values()) {
        for (let script of Object.keys(test.scripts)) {
            let url = script.startsWith(CHILD_PREFIX) ? script.slice(CHILD_PREFIX.length) : script;

            if (tests.has(url.toLowerCase()) || hashSource(script, hashes) === null) {
                delete test.scripts[script];
            }
        }
    }
}

function reporter(results: Map<string, Executed>): Reporter {
    return {
        onTestCaseResult(test: TestCase) {
            results.set(test.id, {
                duration: test.diagnostic()?.duration ?? 0,
                file: test.module.moduleId,
                id: test.id,
                line: test.location!.line,
                name: test.fullName,
                scripts: {},
                state: test.result().state
            });
        }
    };
}

function save(dir: string, file: string, key: string, tests: Executed[], hashes: Map<string, string | null>): void {
    let sources: Record<string, string> = {};

    for (let i = 0, n = tests.length; i < n; i++) {
        for (let script of Object.keys(tests[i]!.scripts)) {
            // Every script left after the run's prune still exists, so it hashes
            sources[script] = hashSource(script, hashes)!;
        }
    }

    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(entryFile(dir, file), JSON.stringify({ key, sources, tests } satisfies Entry));
}


// The project's test files and, unless `dynamic` is off, every test's own coverage: files whose
// cache still holds come from it, the rest run once through vitest with the coverage setup file
const collect = async (options: Options): Promise<Collected> => {
    let output = fs.mkdtempSync(path.join(os.tmpdir(), 'esportsplus-test-audit-')),
        results = new Map<string, Executed>(),
        root = path.resolve(options.root),
        vitest = await createVitest(
            {
                coverage: { enabled: false },
                includeTaskLocation: true,
                maxConcurrency: 1,
                passWithNoTests: true,
                reporters: [reporter(results)],
                retry: 0,
                root,
                watch: false
            },
            { plugins: [inject(output, root)] }
        );

    try {
        let specifications = await vitest.globTestSpecifications(options.filters),
            files = [...new Set(specifications.map((spec) => spec.moduleId))].sort();

        if (!options.dynamic) {
            return { cached: 0, executed: [], files };
        }

        let config = vitest.vite.config.configFile,
            dir = options.cache,
            executed: Executed[] = [],
            hashes = new Map<string, string | null>(),
            stale: TestSpecification[] = [],
            cached = 0;

        for (let i = 0, n = specifications.length; i < n; i++) {
            let spec = specifications[i]!,
                tests = load(dir, spec.moduleId, keyOf(spec.moduleId, root, config), hashes);

            if (tests) {
                cached++;
                executed.push(...tests);
            }
            else {
                stale.push(spec);
            }
        }

        if (stale.length > 0) {
            await vitest.runTestSpecifications(stale);
            absorb(output, root, results);
            prune(results, files, hashes);
        }

        let byFile = Map.groupBy(results.values(), (test) => test.file);

        for (let spec of stale) {
            let tests = byFile.get(spec.moduleId) ?? [];

            executed.push(...tests);

            if (dir && tests.every((test) => test.state !== 'failed')) {
                save(dir, spec.moduleId, keyOf(spec.moduleId, root, config), tests, hashes);
            }
        }

        return { cached, executed, files };
    }
    finally {
        await vitest.close();
        fs.rmSync(output, { force: true, recursive: true });
    }
};


export { collect };
