import type { Context, Rule, Visitor } from '@oxlint/plugins';

import path from 'path';


const INDEX = /^index\.[cm]?[jt]sx?$/;

const meta = {
    docs: {
        description: 'Barrels (`index.ts`) re-export by name, never `export *`'
    },
    messages: {
        star: "Re-export the names from '{{source}}' explicitly instead of `export *`"
    },
    schema: [],
    type: 'suggestion'
} satisfies Rule['meta'];


const create = (context: Context): Visitor => {
    if (!INDEX.test(path.basename(context.filename))) {
        return {};
    }

    return {
        ExportAllDeclaration(node) {
            if (node.exported === null) {
                context.report({ data: { source: node.source.value }, messageId: 'star', node });
            }
        }
    };
};


export default { create, meta } satisfies Rule;
