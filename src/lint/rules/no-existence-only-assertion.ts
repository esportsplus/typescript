import type { Context, ESTree, Rule, Visitor } from '@oxlint/plugins';
import { enclosingFunction, isTestFile } from '../shared';


type Tally = {
    existence: number;
    other: number;
};


const COMPARISONS = new Set(['!=', '!==', '<', '<=', '==', '===', '>', '>=', 'in', 'instanceof']);

const EXISTENCE = new Set(['toBeDefined', 'toBeTruthy']);

const NEGATED_EXISTENCE = new Set(['toBeNull', 'toBeUndefined']);

const TESTS = new Set(['it', 'test']);

const meta = {
    docs: {
        description: 'A test pins a value, transition or error, never only existence (`toBeDefined`, `toBeTruthy`, `not.toBeUndefined`, `not.toBeNull`)'
    },
    messages: {
        existence: 'Every assertion in this test is existence-only; assert the specific value, transition or error'
    },
    schema: [],
    type: 'problem'
} satisfies Rule['meta'];


// `expect(x).not.toBeNull()` as the matcher, whether it is negated, and the subject; null for any other call
function assertion(node: ESTree.CallExpression): { matcher: string; negated: boolean; subject: ESTree.Node | undefined } | null {
    let callee = node.callee;

    if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier') {
        return null;
    }

    let matcher = callee.property.name,
        negated = false,
        object = callee.object;

    while (object.type === 'MemberExpression') {
        if (!object.computed && object.property.type === 'Identifier' && object.property.name === 'not') {
            negated = !negated;
        }

        object = object.object;
    }

    if (object.type !== 'CallExpression' || root(object.callee) !== 'expect') {
        return null;
    }

    return { matcher, negated, subject: object.arguments[0] };
}

function isExistence(matcher: string, negated: boolean, subject: ESTree.Node | undefined): boolean {
    if (subject !== undefined && (
        (subject.type === 'BinaryExpression' && COMPARISONS.has(subject.operator)) ||
        (subject.type === 'UnaryExpression' && subject.operator === '!')
    )) {
        return false;
    }

    return negated ? NEGATED_EXISTENCE.has(matcher) : EXISTENCE.has(matcher);
}

function root(node: ESTree.Node): string | null {
    let current = node;

    while (current.type === 'MemberExpression' || current.type === 'CallExpression') {
        current = current.type === 'CallExpression' ? current.callee : current.object;
    }

    return current.type === 'Identifier' ? current.name : null;
}

// The `it(...)`/`test(...)` call whose callback holds `node`, through any nested callbacks
function test(node: ESTree.Node): ESTree.CallExpression | null {
    for (let fn = enclosingFunction(node); fn !== null; fn = enclosingFunction(fn)) {
        let parent = fn.parent;

        if (parent.type === 'CallExpression' && parent.arguments.includes(fn) && TESTS.has(root(parent.callee) ?? '')) {
            return parent;
        }
    }

    return null;
}


const create = (context: Context): Visitor => {
    if (!isTestFile(context)) {
        return {};
    }

    let tallies = new Map<ESTree.CallExpression, Tally>();

    return {
        CallExpression(node) {
            let found = assertion(node),
                other = found === null && root(node.callee) === 'assert';

            if (found === null && !other) {
                return;
            }

            let owner = test(node);

            if (owner === null) {
                return;
            }

            let tally = tallies.get(owner) ?? { existence: 0, other: 0 };

            if (found !== null && isExistence(found.matcher, found.negated, found.subject)) {
                tally.existence++;
            }
            else {
                tally.other++;
            }

            tallies.set(owner, tally);
        },
        'Program:exit'() {
            for (let [owner, tally] of tallies) {
                if (tally.existence > 0 && tally.other === 0) {
                    context.report({ messageId: 'existence', node: owner.callee });
                }
            }
        }
    };
};


export default { create, meta } satisfies Rule;
