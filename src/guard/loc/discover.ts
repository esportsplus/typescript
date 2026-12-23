import { forEachChild, isIdentifier, isNewExpression, isNoSubstitutionTemplateLiteral, isStringLiteral } from '../adapter';

import type * as ts from '../adapter';
import type { Config as Aliases } from '../../cli/specifiers';

import fs from 'fs';
import path from 'path';
import specifiers from '../../cli/specifiers';


type Family = 'css' | 'glsl' | 'less' | 'sass' | 'scss';

type State = {
    aliases: Aliases;
    exists: Map<string, boolean>;
    reads: Set<string>;
};


// `@import`, `@use` and `@forward` at the start of a statement; the indented syntax ends one at the line
const AT_RULE = /(?:^|[;{}])[ \t\r\n]*@(?:forward|import|use)\b([^;{}]*)/g;

const AT_RULE_SASS = /^[ \t]*@(?:forward|import|use)\b([^\n]*)/gm;

const AT_RULE_TARGET = /\s*(?:(['"])(.*?)\1|url\(\s*(['"]?)(.*?)\3\s*\))\s*(,?)/y;

const BACKSLASH = /\\/g;

const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//g;

const CODE = new Set(['.cjs', '.cts', '.js', '.jsx', '.mjs', '.mts', '.ts', '.tsx']);

const FAMILIES: Readonly<Record<string, Family>> = {
    '.comp': 'glsl',
    '.css': 'css',
    '.frag': 'glsl',
    '.fs': 'glsl',
    '.fsh': 'glsl',
    '.geom': 'glsl',
    '.glsl': 'glsl',
    '.less': 'less',
    '.sass': 'sass',
    '.scss': 'scss',
    '.tesc': 'glsl',
    '.tese': 'glsl',
    '.vert': 'glsl',
    '.vs': 'glsl',
    '.vsh': 'glsl'
};

const INCLUDE = /^[ \t]*#[ \t]*include[ \t]+"([^"\n]+)"/gm;

// Sass's own scheme for a package, `pkg:name/path`
const PACKAGE_SCHEME = /^pkg:/;

const SASS_EXTENSIONS = ['.scss', '.sass', '.css'];

const URL_SCHEME = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;


// The targets of the first `paths` pattern a specifier matches, as TypeScript picks it
function aliased(aliases: Aliases, specifier: string): string[] {
    for (let i = 0, n = aliases.patterns.length; i < n; i++) {
        let pattern = aliases.patterns[i]!;

        if (pattern.wildcard
            ? specifier.length < pattern.prefix.length + pattern.suffix.length || !specifier.startsWith(pattern.prefix) || !specifier.endsWith(pattern.suffix)
            : specifier !== pattern.prefix) {
            continue;
        }

        let capture = pattern.wildcard ? specifier.slice(pattern.prefix.length, specifier.length - pattern.suffix.length) : '';

        return pattern.targets.map((target) => target.replace('*', capture));
    }

    return [];
}

function at(text: string, family: Family): string[] {
    let rule = family === 'sass' ? AT_RULE_SASS : AT_RULE,
        targets: string[] = [];

    for (let statement of text.replace(BLOCK_COMMENT, '').matchAll(rule)) {
        let body = statement[1]!,
            next: RegExpExecArray | null;

        AT_RULE_TARGET.lastIndex = 0;

        while ((next = AT_RULE_TARGET.exec(body)) !== null) {
            targets.push(next[2] ?? next[4]!);

            if (next[5] !== ',') {
                break;
            }
        }
    }

    return targets;
}

// Vite's `?raw`/`?url`/`?inline`/`?worker` and the like, and a `#fragment`
function bare(specifier: string): string {
    for (let i = 1, n = specifier.length; i < n; i++) {
        let char = specifier[i];

        if (char === '?' || char === '#') {
            return specifier.slice(0, i);
        }
    }

    return specifier;
}

// The files a specifier may name, in the order its importer's toolchain tries them
function candidates(family: Family | 'module', target: string): string[] {
    let extension = path.extname(target);

    if (family === 'sass' || family === 'scss') {
        let directory = path.dirname(target),
            name = path.basename(target);

        if (SASS_EXTENSIONS.includes(extension)) {
            return [target, path.join(directory, '_' + name)];
        }

        let out: string[] = [];

        for (let i = 0, n = SASS_EXTENSIONS.length; i < n; i++) {
            out.push(target + SASS_EXTENSIONS[i], path.join(directory, '_' + name + SASS_EXTENSIONS[i]));
        }

        for (let i = 0, n = SASS_EXTENSIONS.length; i < n; i++) {
            out.push(path.join(target, 'index' + SASS_EXTENSIONS[i]), path.join(target, '_index' + SASS_EXTENSIONS[i]));
        }

        return out;
    }

    if (extension === '' && (family === 'css' || family === 'less')) {
        return [target + '.' + family];
    }

    return [target];
}

function exists(state: State, file: string): boolean {
    let cached = state.exists.get(file);

    if (cached !== undefined) {
        return cached;
    }

    let found = fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;

    state.exists.set(file, found);
    state.reads.add(file);

    return found;
}

function first(state: State, family: Family | 'module', targets: ReadonlyArray<string>): string | undefined {
    for (let i = 0, n = targets.length; i < n; i++) {
        let options = candidates(family, targets[i]!);

        for (let j = 0, m = options.length; j < m; j++) {
            if (exists(state, options[j]!)) {
                return options[j]!.replace(BACKSLASH, '/');
            }
        }
    }

    return undefined;
}

function isRelative(specifier: string): boolean {
    return specifier.startsWith('./') || specifier.startsWith('../');
}

// Inside a stylesheet or shader every target is relative to the file first, as Sass, Less and a GLSL
// preprocessor read it; from a module only `./` and `../` are, and `paths` aliases answer the rest
function resolve(state: State, from: string, family: Family | 'module', specifier: string): string | undefined {
    let target = bare(specifier);

    if (target === '' || target.startsWith('/') || URL_SCHEME.test(target)) {
        return undefined;
    }

    if (family === 'module') {
        let extension = path.extname(target);

        if (extension === '' || CODE.has(extension)) {
            return undefined;
        }
    }

    if (family !== 'module' || isRelative(target)) {
        let found = first(state, family, [path.resolve(path.dirname(from), target)]);

        if (found !== undefined || isRelative(target)) {
            return found;
        }
    }

    return first(state, family, aliased(state.aliases, target));
}

function specifiersOf(sf: ts.SourceFile): string[] {
    let out: string[] = [];

    for (let i = 0, n = sf.imports.length; i < n; i++) {
        let node = sf.imports[i]!;

        if (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) {
            out.push(node.text);
        }
    }

    if (sf.text.includes('import.meta.url')) {
        urls(sf, out);
    }

    return out;
}

function targets(text: string, family: Family): string[] {
    if (family !== 'glsl') {
        return at(text, family);
    }

    let out: string[] = [];

    for (let include of text.replace(BLOCK_COMMENT, '').matchAll(INCLUDE)) {
        out.push(include[1]!);
    }

    return out;
}

// `new URL('./x', import.meta.url)`
function urls(sf: ts.SourceFile, out: string[]): void {
    let visit = (node: ts.Node): void => {
        if (isNewExpression(node) && isIdentifier(node.expression) && node.expression.text === 'URL') {
            let args = node.arguments;

            if (
                args?.length === 2 &&
                (isStringLiteral(args[0]!) || isNoSubstitutionTemplateLiteral(args[0]!)) &&
                args[1]!.getText(sf) === 'import.meta.url'
            ) {
                out.push(args[0].text);
            }
        }

        forEachChild(node, visit);
    };

    visit(sf);
}


// Every non-TS/JS file the program reaches: imported by a module (by a relative specifier or a `paths`
// alias; bare package specifiers are skipped), then through stylesheet `@import`/`@use`/`@forward` and
// GLSL `#include`. `sheets` are read as well, whether or not a module imports them. `packages` is every
// stylesheet target no project file answers, a package's when it is bare, and `reads` every path probed on
// the way, the inputs these findings depend on.
const discover = (program: ts.Program, files: ReadonlyArray<ts.SourceFile>, read: (file: string) => string | undefined, sheets: ReadonlyArray<string> = []): { assets: string[]; packages: string[]; reads: string[] } => {
    let assets: string[] = [],
        packages = new Set<string>(),
        queue: string[] = [],
        seen = new Set<string>(),
        state: State = { aliases: specifiers.configure({ ...program.getCompilerOptions() }, []), exists: new Map(), reads: new Set() },
        reach = (file: string | undefined): void => {
            if (file === undefined || seen.has(file)) {
                return;
            }

            seen.add(file);
            assets.push(file);
            queue.push(file);
        };

    for (let i = 0, n = files.length; i < n; i++) {
        let sf = files[i]!,
            found = specifiersOf(sf);

        for (let j = 0, m = found.length; j < m; j++) {
            reach(resolve(state, sf.fileName, 'module', found[j]!));
        }
    }

    for (let i = 0, n = sheets.length; i < n; i++) {
        reach(sheets[i]);
    }

    while (queue.length > 0) {
        let file = queue.pop()!,
            family = FAMILIES[path.extname(file).toLowerCase()];

        if (family === undefined) {
            continue;
        }

        let text = read(file);

        if (text === undefined) {
            continue;
        }

        let found = targets(text, family);

        for (let i = 0, n = found.length; i < n; i++) {
            let target = resolve(state, file, family, found[i]!);

            if (target === undefined && family !== 'glsl') {
                packages.add(found[i]!.replace(PACKAGE_SCHEME, ''));
            }

            reach(target);
        }
    }

    return { assets: assets.sort(), packages: [...packages], reads: [...state.reads].sort() };
};


export default discover;
