import { getEntrySourceFiles } from '../adapter';

import type * as ts from '../adapter';

import discover from '../loc/discover';
import input from '../kernel/input';
import manifests from '../package/manifest';
import path from 'path';
import reader from '../loc/reader';


type Used = {
    readonly inputs: string[];
    readonly packages: string[];
};


const BACKSLASH = /\\/g;

const COMPILED = /\.css$/;

const SHEET = /\.(?:css|less|sass|scss)$/;


// The glob of the sources behind an exported stylesheet, relative to the root: a build output maps back under
// rootDir, a compiled `.css` to any syntax, and a subpath pattern's `*` spans directories. Undefined outside the root
function glob(target: string, root: string, { declarationDir, outDir, rootDir }: ts.CompilerOptions): string | undefined {
    let file = path.resolve(root, target),
        out = [outDir, declarationDir].find((directory) => directory !== undefined && !path.relative(directory, file).startsWith('..')),
        source = path.relative(root, out === undefined ? file : path.join(rootDir ?? root, path.relative(out, file))).replace(BACKSLASH, '/');

    if (source.startsWith('..') || path.isAbsolute(source)) {
        return undefined;
    }

    return source
        .split('/')
        .map((segment) => (segment === '*' ? '**' : segment.includes('*') ? '**/' + segment : segment))
        .join('/')
        .replace(COMPILED, out === undefined ? '.css' : '.{css,less,sass,scss}');
}


// The packages the project's stylesheets load, from the sheets its modules import and the ones package.json exports
const used = (program: ts.Program, data: Readonly<Record<string, unknown>>, root: string): Used => {
    let inputs: string[] = [],
        options = program.getCompilerOptions(),
        sheets: string[] = [];

    for (let target of manifests.leaves([data['exports'], data['main'], data['sass'], data['style']])) {
        let pattern = SHEET.test(target) ? glob(target, root, options) : undefined;

        if (pattern !== undefined) {
            inputs.push(input.pattern(root, pattern));
            sheets.push(...input.expand(root, pattern));
        }
    }

    let { packages, reads } = discover(program, getEntrySourceFiles(program), reader(), sheets);

    return { inputs: [...inputs, ...sheets, ...reads], packages };
};


export default { used };
