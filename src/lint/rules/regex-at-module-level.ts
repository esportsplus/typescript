import type { Context, Rule, Visitor } from '@oxlint/plugins';
import { enclosingFunction } from '../shared';


// A shared `g`/`y` regex carries `lastIndex` across calls, so hoisting one changes behavior
const STATEFUL = /[gy]/;

const meta = {
    docs: {
        description: 'A regex literal inside a function body is a module-level constant (unless it is global or sticky)'
    },
    messages: {
        hoist: 'Move regex {{regex}} to a module-level constant'
    },
    schema: [],
    type: 'suggestion'
} satisfies Rule['meta'];


const create = (context: Context): Visitor => {
    return {
        Literal(node) {
            if ('regex' in node && !STATEFUL.test(node.regex.flags) && enclosingFunction(node) !== null) {
                context.report({ data: { regex: context.sourceCode.getText(node) }, messageId: 'hoist', node });
            }
        }
    };
};


export default { create, meta } satisfies Rule;
