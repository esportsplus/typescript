import rule from '../../../src/lint/rules/file-order';
import tester from '../tester';


tester.run('file-order', rule, {
    invalid: [
        {
            code: [
                "import a from 'a';",
                '',
                '',
                'const B = 1;',
                '',
                '',
                'type T = string;',
                '',
                '',
                'export { B };',
                'export type { T };'
            ].join('\n'),
            errors: [{ message: 'types must come before constants/variables: move it above `const B = 1;` (line 4)' }],
            name: 'reports a type after a constant',
            output: null
        },
        {
            code: [
                'const create = () => 1;',
                '',
                '',
                'function helper() {}',
                '',
                '',
                'export default { create };'
            ].join('\n'),
            errors: [{ message: 'internal functions must come before exported functions/classes: move it above `const create = () => 1;` (line 1)' }],
            name: 'treats a const arrow named by the export statement as exported',
            output: null
        },
        {
            code: [
                'function helper() {}',
                '',
                '',
                'let state = 1;',
                '',
                '',
                'function other() {}',
                '',
                '',
                'type T = string;'
            ].join('\n'),
            errors: [
                { message: 'constants/variables must come before internal functions: move it above `function helper() {}` (line 1)' },
                { message: 'types must come before internal functions: move it above `function helper() {}` (line 1)' }
            ],
            name: 'reports every out-of-order statement',
            output: null
        },
        {
            code: [
                'class Registry {}',
                '',
                '',
                'export const create = () => 1;',
                '',
                '',
                'const registry = new Registry();'
            ].join('\n'),
            errors: [{ message: 'constants/variables must come before exported functions/classes: move it above `export const create = () => 1;` (line 4)' }],
            name: 'still reports a dependent constant placed after a later section',
            output: null
        },
        {
            code: 'class Registry {}\n\n\nconst registry = { run: () => new Registry() };',
            errors: [{ messageId: 'order' }],
            name: 'does not treat a read inside a function body as a load-time dependency',
            output: null
        },
        {
            code: 'class Registry {}\n\n\nlet registry: Registry = load();',
            errors: [{ messageId: 'order' }],
            name: 'does not treat a type annotation as a dependency',
            output: null
        },
        {
            code: 'function make() {}\n\n\nconst DEFAULT = make();',
            errors: [{ messageId: 'order' }],
            name: 'does not treat a hoisted function as a dependency',
            output: null
        },
        {
            code: "import a from 'a';\nconst B = a;\n\nexport { B };",
            errors: [
                { message: 'Expected two blank lines between imports and constants/variables' },
                { message: 'Expected two blank lines between constants/variables and the export statement' }
            ],
            name: 'fixes missing blank lines',
            output: "import a from 'a';\n\n\nconst B = a;\n\n\nexport { B };"
        },
        {
            code: "import a from 'a';\n\n\n\nconst B = a;",
            errors: 1,
            name: 'fixes extra blank lines',
            output: "import a from 'a';\n\n\nconst B = a;"
        },
        {
            code: "import a from 'a'; // why\n// lead\nconst B = a;",
            errors: 1,
            name: 'keeps trailing and leading comments with their statements',
            output: "import a from 'a'; // why\n\n\n// lead\nconst B = a;"
        }
    ],
    valid: [
        [
            "import { a } from 'a';",
            "import type { T } from 't';",
            '',
            "import b from 'b';",
            '',
            '',
            'type U = T;',
            '',
            'interface V {}',
            '',
            '',
            '// comment',
            'const C = 1;',
            '',
            'let state = 0;',
            '',
            '',
            'function helper(): void {}',
            '',
            'class Local {}',
            '',
            '',
            'const create = (): U => a(b, C, state, helper, Local);',
            '',
            'export function direct(): V { return {}; }',
            '',
            '',
            'export default create;',
            'export type { U };'
        ].join('\n'),
        "export const A = 1;\n\n\nexport { b } from './b';",
        [
            "import fs = require('fs');",
            '',
            '',
            'enum E { A }',
            '',
            'namespace N {}',
            '',
            'declare const D: number;',
            '',
            'declare function ambient(): void;',
            '',
            'export default interface I {}'
        ].join('\n'),
        'export default class A {}',
        'type T = string;\n\n\nconst create = (): T => \'\';\n\n\nexport default { create } satisfies Record<string, unknown>;',
        'const create = () => 1;\n\n\nexport = create;',
        'const value = 1;\n\n\nexport = { value };',
        'export const { a } = source;',
        'let b = {};\n\n\nexport default { a: 1, ...b };',
        "import a from 'a';\na();\nconst B = 1;",
        "export * as ts from './ts';\nexport type * from './types';",
        'class Registry {}\nconst registry = new Registry();',
        'export class Registry {}\nconst registry = new Registry();\nconst DEFAULT = registry.get();\n\n\nexport { registry };',
        'export const create = () => 1;\nconst VALUE = create();\n\n\nexport default { VALUE };',
        'export default class Registry {}\nconst registry = new Registry();'
    ]
});
