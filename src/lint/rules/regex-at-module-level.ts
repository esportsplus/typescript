import type { Context, Rule, Visitor } from '@oxlint/plugins';
import { enclosingFunction } from '../shared';


const meta = {
    docs: {
        description: 'A regex literal inside a function body is a module-level constant'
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
            if ('regex' in node && enclosingFunction(node) !== null) {
                context.report({ data: { regex: context.sourceCode.getText(node) }, messageId: 'hoist', node });
            }
        }
    };
};


export default { create, meta } satisfies Rule;
