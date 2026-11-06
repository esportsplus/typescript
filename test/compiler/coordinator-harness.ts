import type { Checker, Program } from 'typescript/async';
import type { Plugin, ReplacementIntent, SharedContext, TransformContext, TransformResult } from '~/compiler/types';
import { isIdentifier } from 'typescript/ast/is';
import type { Node, SourceFile } from 'typescript/ast';

import coordinator from '~/compiler/coordinator';
import languageService from '~/compiler/language-service';
import path from 'path';


const root = process.cwd().split(path.sep).join('/');

const fileName = root + '/src/coordinator-fixture.ts';


function find(file: SourceFile, predicate: (node: Node) => boolean): Node[] {
    let found: Node[] = [];

    file.forEachChild(function visit(n) {
        if (predicate(n)) {
            found.push(n);
        }

        n.forEachChild(visit);
    });

    return found;
}

function makePlugin(transformFn: (ctx: TransformContext) => TransformResult): Plugin {
    return { transform: async (ctx) => transformFn(ctx) };
}

function makeProject(file: SourceFile): { checker: Checker; program: Program } {
    return {
        checker: {} as unknown as Checker,
        program: { getSourceFile: () => file } as unknown as Program
    };
}

function named(name: string): (node: Node) => boolean {
    return (n) => isIdentifier(n) && n.text === name;
}

function parse(code: string, name = fileName): Promise<SourceFile> {
    return languageService.parse(name, code);
}

function replacing(
    predicate: (node: Node) => boolean,
    generate: ReplacementIntent['generate'],
    rest: Omit<TransformResult, 'replacements'> = {}
): Plugin {
    return makePlugin((ctx) => {
        let node = find(ctx.sourceFile, predicate).at(-1);

        if (!node) {
            return {};
        }

        return { ...rest, replacements: [{ generate, node }] };
    });
}

async function transform(plugins: Plugin[], code: string, shared: SharedContext = new Map()) {
    let file = await parse(code);

    return coordinator.transform(plugins, code, file, makeProject(file), root, shared);
}


export { fileName, find, makePlugin, makeProject, named, parse, replacing, root, transform };
