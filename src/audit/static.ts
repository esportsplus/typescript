import {
    API, forEachChild, isArrowFunction, isBlock, isCallExpression, isFunctionDeclaration, isFunctionExpression,
    isIdentifier, isImportDeclaration, isNoSubstitutionTemplateLiteral, isPropertyAccessExpression, isStringLiteral,
    isVariableDeclaration
} from '../guard/adapter';
import { features, isMock, readsSource } from './smells';

import duplicates from '../guard/duplicates/check';
import fs from 'fs';
import path from 'path';

import type * as ts from '../guard/adapter';
import type { Scope } from './smells';
import type { Reason, StaticCase } from './types';


type Site = {
    body: ts.Node | null;
    first: number;
    last: number;
    name: string;
    skipped: boolean;
    todo: boolean;
};


const FIXTURE_REGEX = /fixture/i;

const OWNED_REGEX = /^(?:\.{1,2}(?:\/|$)|\/|~\/|#|@\/)/;

const SUITES = new Set(['describe', 'suite', 'xdescribe']);

const TESTS = new Set(['it', 'test', 'xit', 'xtest']);


function analyzeFile(api: API, file: string, cases: StaticCase[], prints: Map<string, StaticCase[]>): void {
    let retained = api.createSourceFile(file, fs.readFileSync(file, 'utf8'));

    try {
        let sf = retained.sourceFile,
            functions = new Map<string, ts.Node>(),
            scope: Scope = { fakeTimers: sf.text.includes('useFakeTimers'), functions, memo: new Map(), raw: rawImports(sf), sf },
            sites: Site[] = [];

        collectFunctions(sf, functions);
        collectSites(sf, sf, extended(sf), false, sites);

        let mocks: ts.CallExpression[] = [];

        collectMocks(sf, mocks);

        let hoisted = fileMocks(mocks, sites);

        for (let i = 0, n = sites.length; i < n; i++) {
            let entry = sites[i]!,
                found: StaticCase = { file, first: entry.first, last: entry.last, name: entry.name, reasons: reasonsOf(entry, scope, hoisted) };

            cases.push(found);

            if (entry.body && !entry.todo && !(isBlock(entry.body) && entry.body.statements.length === 0)) {
                let print = duplicates.fingerprint(entry.body, true),
                    group = prints.get(print);

                if (group) {
                    group.push(found);
                }
                else {
                    prints.set(print, [found]);
                }
            }
        }
    }
    finally {
        retained.dispose();
    }
}

// `it.skip.each(table)` → ['it', 'skip', 'each']
function chain(node: ts.Node): string[] | null {
    if (isIdentifier(node)) {
        return [node.text];
    }

    if (isPropertyAccessExpression(node)) {
        let names = chain(node.expression);

        return names && [...names, node.name.text];
    }

    return isCallExpression(node) ? chain(node.expression) : null;
}

// Helpers declared anywhere in the file, by name: what a test body's calls resolve to
function collectFunctions(node: ts.Node, out: Map<string, ts.Node>): void {
    if (isFunctionDeclaration(node) && node.name && node.body) {
        out.set(node.name.text, node.body);
    }
    else if (isVariableDeclaration(node) && isIdentifier(node.name) && node.initializer
        && (isArrowFunction(node.initializer) || isFunctionExpression(node.initializer))) {
        out.set(node.name.text, node.initializer.body);
    }

    forEachChild(node, (child) => {
        collectFunctions(child, out);

        return undefined;
    });
}

function collectMocks(node: ts.Node, out: ts.CallExpression[]): void {
    if (isCallExpression(node) && isMock(node)) {
        out.push(node);
    }

    forEachChild(node, (child) => {
        collectMocks(child, out);

        return undefined;
    });
}

function collectSites(node: ts.Node, sf: ts.SourceFile, tests: Set<string>, skipped: boolean, out: Site[]): void {
    let names = isCallExpression(node) ? chain(node.expression) : null;

    if (names && isCallExpression(node) && node.arguments.length > 0 && !names.includes('extend')) {
        let root = names[0]!,
            skip = skipped || root.startsWith('x') || names.includes('skip');

        if (tests.has(root)) {
            out.push(site(node, sf, skip, names.includes('todo')));

            return;
        }

        if (SUITES.has(root)) {
            skipped = skip || names.includes('todo');
        }
    }

    forEachChild(node, (child) => {
        collectSites(child, sf, tests, skipped, out);

        return undefined;
    });
}

// `const it = test.extend({…})` makes `it` a test function too
function extended(sf: ts.SourceFile): Set<string> {
    let tests = new Set(TESTS);

    for (let statement of sf.statements) {
        forEachChild(statement, (list) => {
            forEachChild(list, (declaration) => {
                if (isVariableDeclaration(declaration) && isIdentifier(declaration.name) && declaration.initializer && isCallExpression(declaration.initializer)) {
                    let names = chain(declaration.initializer.expression);

                    if (names?.at(-1) === 'extend' && tests.has(names[0]!)) {
                        tests.add(declaration.name.text);
                    }
                }

                return undefined;
            });

            return undefined;
        });
    }

    return tests;
}

// `vi.mock` hoists to the whole file; a `vi.doMock` outside every test (a hook, the module body) does too
function fileMocks(mocks: ts.CallExpression[], sites: Site[]): string[] {
    let owned: string[] = [];

    for (let i = 0, n = mocks.length; i < n; i++) {
        let call = mocks[i]!;

        if (isPropertyAccessExpression(call.expression) && call.expression.name.text === 'doMock' && sites.some((s) => s.body && call.pos >= s.body.pos && call.end <= s.body.end)) {
            continue;
        }

        own(call, owned);
    }

    return owned;
}

function lineOf(sf: ts.SourceFile, pos: number): number {
    return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function literal(node: ts.Node | undefined): string | null {
    return node && (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) ? node.text : null;
}

// `vi.mock('./x')` or `vi.mock(import('./x'))` of a module the project owns
function own(call: ts.CallExpression, out: string[]): void {
    let arg = call.arguments[0]!,
        specifier = literal(arg) ?? (isCallExpression(arg) ? literal(arg.arguments[0]) : null);

    if (specifier !== null && OWNED_REGEX.test(specifier) && !out.includes(specifier)) {
        out.push(specifier);
    }
}

function rawImports(sf: ts.SourceFile): Set<string> {
    let names = new Set<string>();

    for (let statement of sf.statements) {
        if (!isImportDeclaration(statement)) {
            continue;
        }

        let binding = statement.importClause?.name,
            specifier = literal(statement.moduleSpecifier);

        if (binding && specifier?.endsWith('?raw') && !FIXTURE_REGEX.test(specifier)) {
            names.add(binding.text);
        }
    }

    return names;
}

function reasonsOf(entry: Site, scope: Scope, hoisted: string[]): Reason[] {
    if (entry.todo || !entry.body) {
        return [{ code: 'todo' }];
    }

    let found = features(entry.body, scope),
        count = found.assertions.length,
        owned = [...hoisted],
        reasons: Reason[] = [];

    if (entry.skipped) {
        reasons.push({ code: 'skipped' });
    }

    if (count === 0) {
        reasons.push({ code: 'no-assertions' });
    }
    else if (found.assertions.every((a) => a.kind === 'existence')) {
        reasons.push({ code: 'existence-only', detail: `existence/shape assertions: ${count}` });
    }

    if (found.assertions.some((a) => a.kind === 'exact-output')) {
        reasons.push({ code: 'exact-output', detail: 'snapshot or multi-line exact text' });
    }

    if (readsSource(found, scope)) {
        reasons.push({ code: 'source-text' });
    }

    if (found.sleeps > 0) {
        reasons.push({ code: 'sleep', detail: `fixed waits: ${found.sleeps}` });
    }

    for (let i = 0, n = found.mocks.length; i < n; i++) {
        own(found.mocks[i]!, owned);
    }

    if (owned.length > 0) {
        reasons.push({ code: 'owned-mock', detail: owned.join(', ') });
    }

    return reasons;
}

function site(call: ts.CallExpression, sf: ts.SourceFile, skipped: boolean, todo: boolean): Site {
    let args = call.arguments,
        body: ts.Node | null = null;

    for (let i = 1, n = args.length; i < n; i++) {
        let arg = args[i]!;

        if (isArrowFunction(arg) || isFunctionExpression(arg)) {
            body = arg.body;
            break;
        }
    }

    return {
        body,
        first: lineOf(sf, call.getStart(sf)),
        last: lineOf(sf, body ? body.getStart(sf) : call.getEnd()),
        name: literal(args[0]) ?? args[0]!.getText(sf),
        skipped,
        todo: todo || !body
    };
}


// Every `it`/`test` call site in `files`, with the smells readable without running it
const inspect = (files: ReadonlyArray<string>, root: string): StaticCase[] => {
    let api = new API({ cwd: root }),
        cases: StaticCase[] = [],
        prints = new Map<string, StaticCase[]>();

    try {
        for (let i = 0, n = files.length; i < n; i++) {
            analyzeFile(api, files[i]!, cases, prints);
        }
    }
    finally {
        api.close();
    }

    for (let group of prints.values()) {
        for (let i = 0, n = group.length; group.length > 1 && i < n; i++) {
            let other = group[i === 0 ? 1 : 0]!;

            group[i]!.reasons.push({ code: 'duplicate', detail: `same body as ${path.relative(root, other.file).replaceAll('\\', '/')}:${other.first}` });
        }
    }

    return cases;
};


export { inspect };
