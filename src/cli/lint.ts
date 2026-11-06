import { createRequire } from 'module';
import { PACKAGE_NAME } from '../constants';
import { spawn } from 'child_process';

import fs from 'fs';
import path from 'path';
import timing from '../timing';
import { stripJsonc } from '../jsonc';


const BACKSLASH_REGEX = /\\/g;

// Checked in this order: the repo-only overrides file first, so a project that also holds a published
// `oxlintrc.json` (as this package does) lints with its overrides
const CONFIGS = ['oxlintrc.local.json', '.oxlintrc.json', 'oxlintrc.json'];

const SHARED_CONFIG = fs.realpathSync(path.resolve(import.meta.dirname, '../../oxlintrc.json'));


let require = createRequire(import.meta.url);


function configFor(root: string): string {
    for (let i = 0, n = CONFIGS.length; i < n; i++) {
        let file = path.join(root, CONFIGS[i]);

        if (!fs.existsSync(file)) {
            continue;
        }

        if (!extendsShared(file, new Set())) {
            console.error(
                `${PACKAGE_NAME}: ${slashed(file)} does not extend ${slashed(SHARED_CONFIG)}; `
                + 'extend it so the shared lint rules apply'
            );
        }

        return file;
    }

    return SHARED_CONFIG;
}

function isPath(value: unknown): value is string {
    // oxlint-disable-next-line standards/no-runtime-typeof -- decodes a parsed config at its I/O boundary
    return typeof value === 'string';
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
const extendsShared = (file: string, seen: Set<string>): boolean => {
    if (!fs.existsSync(file)) {
        return false;
    }

    let real = fs.realpathSync(file);

    if (real === SHARED_CONFIG) {
        return true;
    }

    if (seen.has(real)) {
        return false;
    }

    seen.add(real);

    let config: unknown = JSON.parse(stripJsonc(fs.readFileSync(real, 'utf8'))),
        bases: unknown = config instanceof Object
            ? Object.getOwnPropertyDescriptor(config, 'extends')?.value
            : undefined;

    return [bases ?? []].flat()
        .filter(isPath)
        .some((base) => extendsShared(path.resolve(path.dirname(real), base), seen));
};

// Relative to the project root, where oxlint runs. An outDir at or above the root is not ignored, as
// its pattern would ignore the sources too
const ignorePatterns = (root: string, outDir: string | undefined): string[] => {
    let out = path.relative(root, path.resolve(root, outDir ?? 'build')),
        patterns = ['**/node_modules/**', 'test/**/fixtures/**'];

    if (out !== '' && !out.startsWith('..')) {
        patterns.push(`${slashed(out)}/**`);
    }

    return patterns;
};

// oxlint over the project with its own config, or the shared one when it has none; resolves the exit
// code the build ends with
const run = async (tsconfig: string, outDir: string | undefined): Promise<number> => {
    if (process.env.ESPORTSPLUS_LINT === '0') {
        return 0;
    }

    let stop = timing('lint (oxlint --type-aware)'),
        root = path.dirname(path.resolve(tsconfig)),
        args = [
            path.join(path.dirname(require.resolve('oxlint/package.json')), 'bin', 'oxlint'),
            '-c', configFor(root),
            '--type-aware',
            '--deny-warnings',
            `--tsconfig=${path.resolve(tsconfig)}`,
            ...ignorePatterns(root, outDir).map((pattern) => `--ignore-pattern=${pattern}`),
            '.'
        ],
        env = { ...process.env, OXLINT_TSGOLINT_PATH: tsgolint() },
        code = await new Promise<number>((resolve) => {
            spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit' })
                .on('exit', (exit) => resolve(exit === 0 ? 0 : 1));
        });

    stop();

    return code;
};


export default { extendsShared, ignorePatterns, run };
