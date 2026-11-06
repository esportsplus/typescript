import {
    forEachChild, isArrowFunction, isCallExpression, isFunctionDeclaration, isFunctionExpression, isIdentifier,
    isNoSubstitutionTemplateLiteral, isNumericLiteral, isPropertyAccessExpression, isStringLiteral, isVariableDeclaration,
    SyntaxKind
} from '../guard/adapter';

import type * as ts from '../guard/adapter';


type Assertion = {
    call: ts.CallExpression | null;
    kind: 'exact-output' | 'existence' | 'value';
};

type Features = {
    assertions: Assertion[];
    mocks: ts.CallExpression[];
    reads: Set<string>;
    sleeps: number;
};

// What a file's bodies resolve against
type Scope = {
    fakeTimers: boolean;
    functions: Map<string, ts.Node>;
    memo: Map<ts.Node, Features>;
    raw: Set<string>;
    sf: ts.SourceFile;
};


const ASSERT_HELPER_REGEX = /^(?:assert|expect)[A-Z_]/;

const EXACT = new Set(['toBe', 'toEqual', 'toStrictEqual']);

const EXISTENCE = new Set(['toBeDefined', 'toBeFalsy', 'toBeInstanceOf', 'toBeTruthy', 'toBeTypeOf', 'toHaveLength']);

const EXISTENCE_ASSERT = new Set(['exists', 'isDefined', 'isNotNull', 'isNotUndefined', 'isOk', 'ok']);

const EXISTENCE_NEGATED = new Set(['toBeFalsy', 'toBeNaN', 'toBeNull', 'toBeTruthy', 'toBeUndefined', 'toThrow', 'toThrowError']);

const FIXTURE_REGEX = /fixture/i;

// A helper call deeper than this counts as asserting nothing, which only errs toward flagging
const HELPER_DEPTH = 4;

const LOOPS = new Set([SyntaxKind.DoStatement, SyntaxKind.ForInStatement, SyntaxKind.ForOfStatement, SyntaxKind.ForStatement, SyntaxKind.WhileStatement]);

const MOCK_OWNERS = new Set(['vi', 'vitest']);

const MOCKERS = new Set(['doMock', 'mock']);

// Exact text over this many lines is a serialized rendering rather than a value
const MULTILINE = 3;

const NEWLINE_REGEX = /\n/g;

const READERS = new Set(['readFile', 'readFileSync']);

const SLEEPERS_REGEX = /^(?:delay|pause|sleep|wait)$/i;

const SNAPSHOT = new Set([
    'toMatchFileSnapshot', 'toMatchInlineSnapshot', 'toMatchSnapshot', 'toThrowErrorMatchingInlineSnapshot',
    'toThrowErrorMatchingSnapshot'
]);

// Emitted output and fixture inputs are fair to read; the project's own `src` is the subject itself
const SOURCE_PATH_REGEX = /\bsrc\b/;


function assertion(call: ts.CallExpression, sf: ts.SourceFile): Assertion | null {
    let callee = call.expression;

    if (isIdentifier(callee)) {
        return callee.text === 'assert' || callee.text === 'expectTypeOf' || callee.text === 'assertType'
            ? { call: null, kind: 'value' }
            : null;
    }

    if (!isPropertyAccessExpression(callee)) {
        return null;
    }

    let matcher = callee.name.text,
        negated = false,
        target: ts.Node = callee.expression;

    if (isIdentifier(target) && target.text === 'assert') {
        return { call: null, kind: EXISTENCE_ASSERT.has(matcher) ? 'existence' : 'value' };
    }

    while (isPropertyAccessExpression(target)) {
        negated ||= target.name.text === 'not';
        target = target.expression;
    }

    if (!isCallExpression(target) || !isExpect(target.expression)) {
        return null;
    }

    return { call: target, kind: classify(matcher, negated, call, sf) };
}

function classify(matcher: string, negated: boolean, call: ts.CallExpression, sf: ts.SourceFile): Assertion['kind'] {
    let args = call.arguments;

    if (SNAPSHOT.has(matcher) || (!negated && EXACT.has(matcher) && multiline(args[0], sf))) {
        return 'exact-output';
    }

    if (negated) {
        let nothing = args.length === 1 && (args[0]!.kind === SyntaxKind.NullKeyword || (isIdentifier(args[0]!) && args[0].text === 'undefined'));

        return EXISTENCE_NEGATED.has(matcher) || (EXACT.has(matcher) && nothing) ? 'existence' : 'value';
    }

    if (EXISTENCE.has(matcher) || (args.length === 0 && matcher.startsWith('toThrow')) || (args.length === 1 && matcher === 'toHaveProperty')) {
        return 'existence';
    }

    return 'value';
}

function empty(): Features {
    return { assertions: [], mocks: [], reads: new Set(), sleeps: 0 };
}

function isExpect(node: ts.Node): boolean {
    return (isIdentifier(node) && node.text === 'expect')
        || (isPropertyAccessExpression(node) && isIdentifier(node.expression) && node.expression.text === 'expect');
}

function isFunctionLike(node: ts.Node): boolean {
    return isArrowFunction(node) || isFunctionDeclaration(node) || isFunctionExpression(node);
}

// The call's result is source text: it reads a source file, or calls a helper that does
function markRead(call: ts.CallExpression, reads: Set<string>): void {
    reads.add(`@${call.pos}`);

    for (let node: ts.Node = call.parent; !isFunctionLike(node); node = node.parent) {
        if (isVariableDeclaration(node) && isIdentifier(node.name)) {
            reads.add(node.name.text);

            return;
        }
    }
}

function merge(into: Features, from: Features): void {
    into.assertions.push(...from.assertions);
    into.sleeps += from.sleeps;
}

function multiline(node: ts.Node | undefined, sf: ts.SourceFile): boolean {
    if (!node || (node.kind !== SyntaxKind.StringLiteral && node.kind !== SyntaxKind.NoSubstitutionTemplateLiteral && node.kind !== SyntaxKind.TemplateExpression)) {
        return false;
    }

    let text = isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node) ? node.text : node.getText(sf);

    return (text.match(NEWLINE_REGEX)?.length ?? 0) >= MULTILINE - 1;
}

function nameOf(callee: ts.Node): string | null {
    if (isIdentifier(callee)) {
        return callee.text;
    }

    return isPropertyAccessExpression(callee) ? callee.name.text : null;
}

// `readFileSync('src/…')`: the project's own source, not a fixture's
function readsSourcePath(call: ts.CallExpression, sf: ts.SourceFile): boolean {
    let text = call.arguments.map((arg) => arg.getText(sf)).join(', ');

    return SOURCE_PATH_REGEX.test(text) && !FIXTURE_REGEX.test(text);
}

function references(node: ts.Node, reads: Set<string>, raw: Set<string>): boolean {
    if (isIdentifier(node) && (reads.has(node.text) || raw.has(node.text))) {
        return true;
    }

    if (isCallExpression(node) && reads.has(`@${node.pos}`)) {
        return true;
    }

    return forEachChild(node, (child) => references(child, reads, raw) || undefined) ?? false;
}

function sleep(call: ts.CallExpression, name: string): boolean {
    let args = call.arguments,
        delay = name === 'setTimeout' ? args[args.length > 1 ? 1 : 0] : SLEEPERS_REGEX.test(name) ? args[0] : undefined;

    return delay !== undefined && isNumericLiteral(delay) && Number(delay.text) > 0;
}

function visit(node: ts.Node, scope: Scope, depth: number, loops: number, out: Features): void {
    if (isCallExpression(node)) {
        visitCall(node, scope, depth, loops, out);
    }

    let inner = LOOPS.has(node.kind) ? loops + 1 : loops;

    forEachChild(node, (child) => {
        visit(child, scope, depth, inner, out);

        return undefined;
    });
}

function visitCall(call: ts.CallExpression, scope: Scope, depth: number, loops: number, out: Features): void {
    let found = assertion(call, scope.sf),
        name = nameOf(call.expression);

    if (found) {
        out.assertions.push(found);
    }

    if (!name) {
        return;
    }

    if (READERS.has(name) && readsSourcePath(call, scope.sf)) {
        markRead(call, out.reads);
    }
    else if (isMock(call)) {
        out.mocks.push(call);
    }
    else if (!scope.fakeTimers && loops === 0 && sleep(call, name)) {
        out.sleeps++;
    }

    let local = isIdentifier(call.expression) ? scope.functions.get(name) : undefined;

    if (local && depth < HELPER_DEPTH) {
        let inner = features(local, scope, depth + 1);

        merge(out, inner);

        if (inner.reads.size > 0) {
            markRead(call, out.reads);
        }
    }
    else if (!found && !local && ASSERT_HELPER_REGEX.test(name)) {
        out.assertions.push({ call: null, kind: 'value' });
    }
}


// What a test body does, following calls into the file's own helper functions. A polling sleep
// inside a loop waits on a condition, so only straight-line sleeps count.
const features = (body: ts.Node, scope: Scope, depth = 0): Features => {
    let cached = scope.memo.get(body);

    if (cached) {
        return cached;
    }

    let out = empty();

    scope.memo.set(body, out);
    visit(body, scope, depth, 0, out);

    return out;
};

// `vi.mock(…)`, `vitest.doMock(…)`
const isMock = (call: ts.CallExpression): boolean => {
    let callee = call.expression;

    return isPropertyAccessExpression(callee) && MOCKERS.has(callee.name.text) && isIdentifier(callee.expression) && MOCK_OWNERS.has(callee.expression.text);
};

// Whether an assertion reads the subject's own source text: a `?raw` import or a source-file read
const readsSource = (found: Features, scope: Scope): boolean => {
    if (found.reads.size === 0 && scope.raw.size === 0) {
        return false;
    }

    for (let i = 0, n = found.assertions.length; i < n; i++) {
        let call = found.assertions[i]!.call;

        if (call && references(call, found.reads, scope.raw)) {
            return true;
        }
    }

    return false;
};


export { features, isMock, readsSource };
export type { Scope };
