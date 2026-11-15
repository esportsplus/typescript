import { createRequire } from 'module';
import { PACKAGE_NAME } from '../constants';
import { spawn } from 'child_process';

import fs from 'fs';
import oxlint from '../oxlint';
import path from 'path';
import timing from '../timing';


const BACKSLASH_REGEX = /\\/g;

const DECLARATION_REGEX = /\.d\.[cm]?ts$/;

const SEPARATOR_REGEX = /[\\/]/;

const SHARED_CONFIG = fs.realpathSync(path.resolve(import.meta.dirname, '../../oxlintrc.json'));


let require = createRequire(import.meta.url);


function configFor(root: string): string {
    let file = oxlint.find(root);

    if (file === undefined) {
        return SHARED_CONFIG;
    }

    if (!extendsShared(file)) {
        console.error(
            `${PACKAGE_NAME}: ${slashed(file)} does not extend ${slashed(SHARED_CONFIG)}; `
            + 'extend it so the shared lint rules apply'
        );
    }

    return file;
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

// oxlint over what the project compiles with its own config, or the shared one when it has none;
// resolves the exit code the build ends with
const run = async (tsconfig: string, outDir: string | undefined, fileNames: string[]): Promise<number> => {
    if (process.env.ESPORTSPLUS_LINT === '0') {
        return 0;
    }

    let root = path.dirname(path.resolve(tsconfig)),
        paths = targets(root, fileNames);

    if (paths.length === 0) {
        return 0;
    }

    let stop = timing('lint (oxlint --type-aware)'),
        args = [
            path.join(path.dirname(require.resolve('oxlint/package.json')), 'bin', 'oxlint'),
            '-c', configFor(root),
            '--type-aware',
            `--tsconfig=${path.resolve(tsconfig)}`,
            ...ignorePatterns(root, outDir).map((pattern) => `--ignore-pattern=${pattern}`),
            ...paths
        ],
        env = { ...process.env, OXLINT_TSGOLINT_PATH: tsgolint() },
        code = await new Promise<number>((resolve) => {
            spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit' })
                .on('error', (error) => {
                    console.error(`${PACKAGE_NAME}: lint failed to start: ${error.message}`);
                    resolve(1);
                })
                .on('exit', (exit) => resolve(exit === 0 ? 0 : 1));
        });

    stop();

    return code;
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


export default { extendsShared, ignorePatterns, run, targets };
