import { createRequire } from 'module';
import type { Inputs } from './passed';
import { PACKAGE_NAME } from '../constants';
import { spawn } from 'child_process';

import fs from 'fs';
import os from 'os';
import oxlint from '../oxlint';
import passed from './passed';
import path from 'path';
import timing from '../timing';


// A lint running beside the build's other checks
type Linting = {
    // Ends the lint unreported, for a build that failed without it
    cancel: () => Promise<void>;
    // Prints what the lint reported, resolving the exit code the build ends with
    finish: () => Promise<number>;
};


const BACKSLASH_REGEX = /\\/g;

const DECLARATION_REGEX = /\.d\.[cm]?ts$/;

const IGNORE_FILES = ['.eslintignore', '.gitignore', '.oxlintignore'];

const LINTED_REGEX = /\.(?:[cm]?[jt]sx?|astro|svelte|vue)$/;

const NONE: Linting = {
    cancel: () => Promise.resolve(),
    finish: () => Promise.resolve(0)
};

const SEPARATOR_REGEX = /[\\/]/;

const SHARED_CONFIG = fs.realpathSync(path.resolve(import.meta.dirname, '../../oxlintrc.json'));


let require = createRequire(import.meta.url);


// Every file under `target` the lint may read, sources and ignore files alike
function collect(target: string, files: string[]): void {
    if (!fs.statSync(target, { throwIfNoEntry: false })?.isDirectory()) {
        files.push(target);
        return;
    }

    for (let entry of fs.readdirSync(target, { withFileTypes: true })) {
        let file = path.join(target, entry.name);

        if (entry.isDirectory()) {
            if (entry.name !== 'node_modules') {
                collect(file, files);
            }
        }
        else if (LINTED_REGEX.test(entry.name) || IGNORE_FILES.includes(entry.name)) {
            files.push(file);
        }
    }
}

// The files a lint reads beside the program's: its configs, the ignore files above and under its
// targets, and what the targets hold that the project does not compile. Null when a config of the
// project's own loads a local plugin, whose imports are not known
function reads(root: string, config: string, paths: string[]): string[] | null {
    let files: string[] = [];

    for (let [file, parsed] of oxlint.chain(config, () => true)) {
        if (file !== SHARED_CONFIG && oxlint.plugins(parsed).some((plugin) => plugin.startsWith('.') || path.isAbsolute(plugin))) {
            return null;
        }

        files.push(file);
    }

    for (let directory = root; ; directory = path.dirname(directory)) {
        files.push(...IGNORE_FILES.map((name) => path.join(directory, name)));

        if (path.dirname(directory) === directory) {
            break;
        }
    }

    for (let i = 0, n = paths.length; i < n; i++) {
        collect(path.join(root, paths[i]), files);
    }

    return files.sort();
}

// The shared config names its JS plugins bare, and oxlint resolves them from the path a config reached it
// by: a link in the consumer's node_modules, which under pnpm has none of this package's dependencies
// beside it. NODE_PATH is node's fallback, so a plugin the consumer installs itself still wins
function modulePath(): string {
    return [
        ...require.resolve.paths(PACKAGE_NAME)!.filter((directory) => fs.existsSync(directory)),
        ...(process.env.NODE_PATH ? [process.env.NODE_PATH] : [])
    ].join(path.delimiter);
}

// tsgolint can outlive a killed oxlint by a moment and hold the log open; the OS clears its temp directory
function discard(directory: string): void {
    try {
        fs.rmSync(directory, { force: true, recursive: true });
    }
    catch {
        // left for the OS
    }
}

function slashed(file: string): string {
    return file.replace(BACKSLASH_REGEX, '/');
}

// oxlint looks for tsgolint on PATH and in node_modules/.bin, where a consumer's package manager need not
// link this package's dependency; the platform binary shares node's extension (.exe or none)
function tsgolint(): string {
    let binary = `@oxlint-tsgolint/${process.platform}-${process.arch}/tsgolint${path.extname(process.execPath)}`;

    return createRequire(require.resolve('oxlint-tsgolint/package.json')).resolve(binary);
}


// Whether the oxlint config at `file` is, or extends through any chain of `extends`, the shared config
const extendsShared = (file: string): boolean => oxlint.chain(file, () => true).has(SHARED_CONFIG);

// Relative to the project root, where oxlint runs. An outDir at or above the root is not ignored, as
// its pattern would ignore the sources too
const ignorePatterns = (root: string, outDir: string | undefined): string[] => {
    let out = path.relative(root, path.resolve(root, outDir ?? 'build')),
        patterns = ['**/node_modules/**', '.esportsplus-tsc-*/**', 'test/**/fixtures/**', 'test/.*/**'];

    if (out !== '' && !out.startsWith('..')) {
        patterns.push(`${slashed(out)}/**`);
    }

    return patterns;
};

// Lints what the project compiles, resolving the exit code the build ends with
const run = (tsconfig: string, outDir: string | undefined, fileNames: string[]): Promise<number> => {
    return start(tsconfig, outDir, fileNames).finish();
};

// Starts oxlint over what the project compiles with its own config, or the shared one when it has none.
// It writes to a file: the build's checks block this thread, and a full pipe would block oxlint in turn.
// With `inputs`, a lint that passed on the same ones is not run again but reprints what it reported
const start = (tsconfig: string, outDir: string | undefined, fileNames: string[], inputs?: Inputs): Linting => {
    let root = path.dirname(path.resolve(tsconfig)),
        paths = process.env.ESPORTSPLUS_LINT === '0' ? [] : targets(root, fileNames);

    if (paths.length === 0) {
        return NONE;
    }

    let config = oxlint.find(root) ?? SHARED_CONFIG,
        args = [
            '-c', config,
            '--type-aware',
            `--tsconfig=${path.resolve(tsconfig)}`,
            ...ignorePatterns(root, outDir).map((pattern) => `--ignore-pattern=${pattern}`),
            ...paths
        ],
        colors = process.stdout.isTTY && process.env.NO_COLOR === undefined ? { FORCE_COLOR: '1' } : {},
        extra = inputs && reads(root, config, paths),
        known = inputs && extra ? passed.open('lint', inputs, extra, [...args, JSON.stringify(colors)]) : null,
        warn = (): void => {
            if (!extendsShared(config)) {
                console.error(
                    `${PACKAGE_NAME}: ${slashed(config)} does not extend ${slashed(SHARED_CONFIG)}; `
                    + 'extend it so the shared lint rules apply'
                );
            }
        };

    if (known?.output !== undefined) {
        let output = known.output;

        return {
            cancel: NONE.cancel,
            finish: () => {
                warn();
                process.stdout.write(output);

                return Promise.resolve(0);
            }
        };
    }

    let directory = fs.mkdtempSync(path.join(os.tmpdir(), 'esportsplus-lint-')),
        log = path.join(directory, 'output'),
        descriptor = fs.openSync(log, 'w'),
        failure: Error | undefined,
        stop = timing('lint (oxlint --type-aware)'),
        child = spawn(process.execPath, [path.join(path.dirname(require.resolve('oxlint/package.json')), 'bin', 'oxlint'), ...args], {
            cwd: root,
            env: { ...process.env, ...colors, NODE_PATH: modulePath(), OXLINT_TSGOLINT_PATH: tsgolint() },
            stdio: ['ignore', descriptor, descriptor]
        }),
        kill = (): void => {
            child.kill();
        },
        abandon = (): void => {
            kill();
            discard(directory);
        },
        exited = new Promise<number>((resolve) => {
            child
                .on('error', (error) => {
                    failure = error;
                    resolve(1);
                })
                .on('exit', (code) => resolve(code === 0 ? 0 : 1));
        }).finally(() => {
            process.off('exit', abandon);
            stop();
        });

    fs.closeSync(descriptor);
    process.once('exit', abandon);

    return {
        cancel: async () => {
            kill();
            await exited;
            discard(directory);
        },
        finish: async () => {
            let code = await exited,
                output = fs.readFileSync(log, 'utf8');

            discard(directory);
            warn();
            process.stdout.write(output);

            if (failure) {
                console.error(`${PACKAGE_NAME}: lint failed to start: ${failure.message}`);
            }
            else if (code === 0) {
                known?.keep(output);
            }

            return code;
        }
    };
};

// The top-level directories and files under the root holding the project's sources, so oxlint walks
// only what the project compiles while its argv stays short (Windows caps a command line's length)
const targets = (root: string, fileNames: string[]): string[] => {
    let paths = new Set<string>();

    for (let i = 0, n = fileNames.length; i < n; i++) {
        let relative = path.relative(root, path.resolve(root, fileNames[i]));

        if (
            relative === ''
            || relative.startsWith('..')
            || path.isAbsolute(relative)
            || DECLARATION_REGEX.test(relative)
        ) {
            continue;
        }

        let segments = relative.split(SEPARATOR_REGEX);

        if (segments.includes('node_modules')) {
            continue;
        }

        paths.add(segments[0]);
    }

    return [...paths].sort();
};


export default { extendsShared, ignorePatterns, run, start, targets };
