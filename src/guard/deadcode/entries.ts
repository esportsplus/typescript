import { isBuiltin } from 'module';

import fs from 'fs';
import manifests from '../package/manifest';
import oxlint from '../../oxlint';
import pages from './pages';
import path from 'path';


type Context = {
    readonly inputs: Set<string>;
    // Non-consumer project files, by path without extension
    readonly bases: ReadonlyArray<[string, string]>;
    readonly outs: ReadonlyArray<string>;
    readonly packages: Set<string>;
    // Project files by fold()ed path
    readonly project: ReadonlyMap<string, string>;
    readonly root: string;
    readonly rootDir: string;
};

type Entries = {
    // Commands package.json scripts run
    readonly commands: Set<string>;
    readonly files: Set<string>;
    // Files read outside the program: scripts the targets name, dependency manifests
    readonly inputs: Set<string>;
    // Specifiers the scripts a target names import, and the JS plugins the project's oxlint configs load
    readonly packages: Set<string>;
};

type Options = {
    readonly declarationDir?: string;
    readonly outDir?: string;
    readonly rootDir?: string;
};


// A package specifier: not relative, absolute, a `#` import, or a URL or drive path (`file:`, `C:`)
const BARE = /^(?![./#]|[a-z][a-z\d+.-]*:)/i;

// Flags of `node` whose argument is code, not a file to run
const EVAL = new Set(['--eval', '--print', '-e', '-p']);

// Flags of `node` that take the next word as their argument
const FLAG_ARGUMENT = new Set(['--conditions', '--import', '--loader', '--require', '-C', '-r']);

const OUTPUT = /(?:\.d\.[cm]?ts|\.[cm]?jsx?)$/;

const PACKAGE_MANAGERS = new Set(['bun', 'npm', 'pnpm', 'yarn']);

const PACKAGE_RUNNERS = new Set(['bunx', 'npx', 'pnpx']);

const RUN = new Set(['dlx', 'exec', 'x']);

const SCRIPT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"])([^'"\n]+)\1/g;

const SOURCE = /\.[cm]?[jt]sx?$/;

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];


// Windows paths compare case-insensitively: the program and the manifest's root can disagree on the
// drive letter (`g:\` vs `G:\`)
function fold(file: string): string {
    return process.platform === 'win32' ? file.toLowerCase() : file;
}

function slash(file: string): string {
    return file.replace(/\\/g, '/');
}

// The words of each command a script runs, split at `&&`, `||`, `|`, `&` and `;` outside quotes
function commandsOf(script: string): string[][] {
    let commands: string[][] = [[]],
        quote = '',
        word: string | undefined,
        flush = (): void => {
            if (word !== undefined) {
                commands.at(-1)!.push(word);
                word = undefined;
            }
        };

    for (let i = 0, n = script.length; i < n; i++) {
        let char = script[i]!;

        if (quote !== '') {
            if (char === quote) {
                quote = '';
            }
            else {
                word += char;
            }
        }
        else if (char === '"' || char === '\'') {
            quote = char;
            word ??= '';
        }
        else if (/\s/.test(char)) {
            flush();
        }
        else if ('&;|'.includes(char)) {
            flush();
            commands.push([]);
        }
        else {
            word = (word ?? '') + char;
        }
    }

    flush();

    return commands.filter((words) => words.length > 0);
}

// The executable a command runs: past env assignments and `npx x` / `pnpm exec x`
function executable(words: ReadonlyArray<string>): number {
    let i = 0;

    while (i < words.length && /^\w+=/.test(words[i]!)) {
        i++;
    }

    if (PACKAGE_RUNNERS.has(words[i]!)) {
        i++;
    }
    else if (PACKAGE_MANAGERS.has(words[i]!) && RUN.has(words[i + 1]!)) {
        i += 2;
    }

    while (i < words.length - 1 && words[i]!.startsWith('-')) {
        i++;
    }

    return i;
}

function inside(directory: string, file: string): boolean {
    return fold(file).startsWith(fold(directory) + '/');
}

// A target is a project file, a build output (mapped back to its source under rootDir), or a script outside the
// program; a subpath pattern (`./build/*.js`) takes every project file under the directory before its `*`
function map(context: Context, target: string, follow: boolean): string[] {
    let file = slash(path.resolve(context.root, target)),
        out = context.outs.find((directory) => inside(directory, file)),
        source = out === undefined ? file : path.posix.join(context.rootDir, file.slice(out.length + 1)),
        project = context.project.get(fold(file));

    if (source.includes('*')) {
        let directory = source.slice(0, source.lastIndexOf('/', source.indexOf('*')));

        return context.bases.map(([, project]) => project).filter((project) => inside(directory, project));
    }

    if (project !== undefined) {
        return [project];
    }

    if (out !== undefined) {
        return OUTPUT.test(source) ? sources(context, source.replace(OUTPUT, '')) : [];
    }

    return follow ? script(context, file) : [];
}

// The file `node` runs, unless it evaluates code instead
function nodeTarget(words: ReadonlyArray<string>, from: number): string | undefined {
    for (let i = from, n = words.length; i < n; i++) {
        let word = words[i]!;

        if (EVAL.has(word)) {
            return undefined;
        }

        if (FLAG_ARGUMENT.has(word)) {
            i++;
        }
        else if (!word.startsWith('-')) {
            return word;
        }
    }

    return undefined;
}

// The JS plugins the project's oxlint configs load: the config the lint picks, the root `oxlintrc.json` and
// `.oxlintrc.json`, and the configs they extend inside the project (outside node_modules)
function plugins(context: Context): string[] {
    let root = context.root,
        starts = [oxlint.find(root), path.join(root, 'oxlintrc.json'), path.join(root, '.oxlintrc.json')],
        within = (base: string): boolean => inside(root, slash(base)) && !slash(base).includes('/node_modules/'),
        out: string[] = [];

    for (let file of oxlint.candidates(root)) {
        context.inputs.add(slash(file));
    }

    for (let start of starts.filter((file) => file !== undefined)) {
        for (let [file, config] of oxlint.chain(start, within)) {
            let directory = path.dirname(file);

            context.inputs.add(slash(file));
            out.push(...oxlint.plugins(config).map((specifier) => (
                BARE.test(specifier) ? specifier : path.resolve(directory, specifier)
            )));
        }
    }

    return out;
}

// Relative imports follow one level, back into the program; bare ones are packages it uses
function script(context: Context, file: string): string[] {
    let files: string[] = [];

    context.inputs.add(file);

    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
        return files;
    }

    for (let [, , specifier] of fs.readFileSync(file, 'utf8').matchAll(SCRIPT_SPECIFIER)) {
        if (specifier!.startsWith('.')) {
            files.push(...map(context, path.posix.join(path.posix.dirname(file), specifier!), false));
        }
        else {
            context.packages.add(specifier!);
        }
    }

    return files;
}

// The project files at `base`, a path under rootDir without extension. A rootDir
// wider than the build's (a dev config that also takes in tests) misses them; the shallowest project files
// whose path ends in the same relative path stand in for them then
function sources(context: Context, base: string): string[] {
    let direct = SOURCE_EXTENSIONS.map((extension) => context.project.get(fold(base + extension))).filter((file) => file !== undefined);

    if (direct.length > 0) {
        return direct;
    }

    let suffix = '/' + path.posix.relative(context.rootDir, base),
        matches = context.bases.filter(([stem]) => fold(stem).endsWith(fold(suffix))),
        depth = Math.min(...matches.map(([stem]) => stem.split('/').length));

    return matches.filter(([stem]) => stem.split('/').length === depth).map(([, file]) => file);
}


// The package's entry points: `exports`, `main`, `types` and `bin` targets, the files scripts run with `node`, and
// what the root's HTML pages load
const resolve = (data: Readonly<Record<string, unknown>>, options: Options, root: string, project: ReadonlyArray<string>, consumers: ReadonlySet<string>): Entries => {
    let commands = new Set<string>(),
        context: Context = {
            bases: project.filter((file) => !consumers.has(file)).map((file) => [file.replace(SOURCE, ''), file]),
            inputs: new Set(),
            outs: [options.outDir, options.declarationDir].filter((directory) => directory !== undefined).map(slash),
            packages: new Set(),
            project: new Map(project.map((file) => [fold(file), file])),
            root: slash(root),
            // TypeScript's own default: the directory holding the tsconfig
            rootDir: slash(options.rootDir ?? root),
        },
        files = new Set<string>(),
        page = pages.load(context.root, context.inputs),
        targets = manifests.leaves([data['exports'], data['main'], data['types'], data['typings'], data['bin']]);

    for (let script of Object.values(manifests.isRecord(data['scripts']) ? data['scripts'] : {})) {
        for (let words of typeof script === 'string' ? commandsOf(script) : []) {
            let at = executable(words),
                command = words[at],
                target = command === 'node' ? nodeTarget(words, at + 1) : undefined;

            if (command !== undefined) {
                commands.add(command);
            }

            if (target !== undefined) {
                targets.push(target);
            }
        }
    }

    for (let i = 0, n = targets.length; i < n; i++) {
        for (let file of map(context, targets[i]!, true)) {
            files.add(file);
        }
    }

    for (let file of page.files.flatMap((target) => map(context, target, false))) {
        files.add(file);
    }

    for (let specifier of page.packages) {
        context.packages.add(specifier);
    }

    for (let specifier of plugins(context)) {
        if (BARE.test(specifier)) {
            context.packages.add(specifier);
            continue;
        }

        for (let file of map(context, specifier, false)) {
            files.add(file);
        }
    }

    return { commands, files, inputs: context.inputs, packages: context.packages };
};

// The dependencies (`dependencies`, `peerDependencies`) nothing uses: `specifiers` and `entries.packages` name the
// used packages, `@types/x` follows `x`, `@types/node` any Node built-in, `compilerOptions.types` its names, and a
// package is also used when a script runs one of its `bin` commands
const unused = (data: Readonly<Record<string, unknown>>, root: string, specifiers: Iterable<string>, types: ReadonlyArray<string>, entries: Entries): [string, string][] => {
    let names = new Set<string>(),
        out: [string, string][] = [];

    for (let specifier of [...specifiers, ...entries.packages, ...types]) {
        if (!isBuiltin(specifier) && !BARE.test(specifier)) {
            continue;
        }

        let name = isBuiltin(specifier) ? 'node' : packageOf(specifier);

        names.add(name);
        names.add('@types/' + (name.startsWith('@') ? name.slice(1).replace('/', '__') : name));
    }

    for (let field of ['dependencies', 'peerDependencies']) {
        for (let name of Object.keys(manifests.isRecord(data[field]) ? data[field] : {})) {
            if (!names.has(name) && !bins(root, name, entries.inputs).some((command) => entries.commands.has(command))) {
                out.push([field, name]);
            }
        }
    }

    return out;
};


// The commands an installed package provides
function bins(root: string, name: string, inputs: Set<string>): string[] {
    let directory = slash(path.join(root, 'node_modules', name)),
        bin = manifests.load(directory)?.data['bin'];

    inputs.add(directory + '/package.json');

    return typeof bin === 'string' ? [name.slice(name.lastIndexOf('/') + 1)] : Object.keys(manifests.isRecord(bin) ? bin : {});
}

function packageOf(specifier: string): string {
    let parts = specifier.split('/');

    return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
}


export default { resolve, unused };
