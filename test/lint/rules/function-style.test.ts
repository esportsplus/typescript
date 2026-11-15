import rule from '../../../src/lint/rules/function-style';
import tester from '../tester';


tester.run('function-style', rule, {
    invalid: [
        {
            code: 'const helper = (a: number): number => {\n    return a + 1;\n};',
            errors: [{ message: "Internal function 'helper' must be a `function` declaration" }],
            name: 'converts an internal block arrow',
            output: 'function helper(a: number): number {\n    return a + 1;\n}'
        },
        {
            code: 'let helper = async <T>(a: T) => a;',
            errors: 1,
            name: 'converts an internal expression arrow',
            output: 'async function helper<T>(a: T) {\n    return a;\n}'
        },
        {
            code: 'const helper = a => ({ a });',
            errors: 1,
            name: 'parenthesizes a bare parameter',
            output: 'function helper(a) {\n    return ({ a });\n}'
        },
        {
            code: 'const helper = function* (a: number) { yield a; };',
            errors: 1,
            name: 'converts a function expression',
            output: 'function* helper(a: number) { yield a; }'
        },
        {
            code: 'const helper: Handler = () => {};',
            errors: 1,
            name: 'does not fix an annotated variable',
            output: null
        },
        {
            code: 'const helper = (a: number) =>\n    a +\n    1;',
            errors: 1,
            name: 'does not fix a multi-line expression body',
            output: null
        },
        {
            code: 'function create(a: number): number {\n    return a;\n}\n\n\nexport default { create };',
            errors: [{ message: "Exported function 'create' must be a `const` arrow" }],
            name: 'converts a function named by the export statement',
            output: 'const create = (a: number): number => {\n    return a;\n};\n\n\nexport default { create };'
        },
        {
            code: 'export async function load<T>(a: T) { return a; }',
            errors: 1,
            name: 'converts an inline export',
            output: 'export const load = async <T>(a: T) => { return a; };'
        },
        {
            code: 'export function self() { return this; }',
            errors: 1,
            name: 'does not fix a function that uses this',
            output: null
        },
        {
            code: 'const helper = a => a;',
            errors: 1,
            name: 'parenthesizes a bare parameter with no parens anywhere',
            output: 'function helper(a) {\n    return a;\n}'
        },
        {
            code: 'export function nested() { return () => this; }',
            errors: 1,
            name: 'does not fix a function whose arrow uses this',
            output: null
        },
        {
            code: 'export function variadic() { return arguments.length; }',
            errors: 1,
            name: 'does not fix a function that uses arguments',
            output: null
        },
        {
            code: 'export function pick<T>(a: T) { return a; }',
            errors: 1,
            filename: 'src/a.tsx',
            name: 'does not fix a generic function in TSX',
            output: null
        },
        {
            code: 'export function* gen() { yield 1; }',
            errors: 1,
            name: 'does not fix a generator',
            output: null
        },
        {
            code: 'export function f(a: string): void;\nexport function f(a: unknown) {}',
            errors: 1,
            name: 'does not fix overloads',
            output: null
        },
        {
            code: "import { build } from 'b';\nconst DEFAULT = build();\nexport function make() { return 1; }",
            errors: 1,
            name: 'does not fix a function after a load-time call that might reach it',
            output: null
        },
        {
            code: 'const CACHE = new Map();\nexport function make() { return CACHE; }',
            errors: 1,
            name: 'fixes a function after a load-time call to a global',
            output: 'const CACHE = new Map();\nexport const make = () => { return CACHE; };'
        },
        {
            code: 'export default function () {}',
            errors: [{ message: 'Default-exported function must be a `const` arrow: `const x = () => ...; export default x`' }],
            name: 'reports an anonymous default export',
            output: null
        },
        {
            code: 'export default function make() {}',
            errors: [{ message: 'Default-exported function must be a `const` arrow: `const make = () => ...; export default make`' }],
            name: 'reports a named default export',
            output: null
        },
        {
            code: 'function contains() {}\n\n\nexport default shared({ contains });',
            errors: [{ message: "Exported function 'contains' must be a `const` arrow" }],
            name: 'treats a member of a default-exported call argument as exported',
            output: 'const contains = () => {};\n\n\nexport default shared({ contains });'
        },
        {
            code: "function contains() {}\nlet service = shared('service', () => ({ contains }));\n\n\nexport default service;",
            errors: [{ message: "Exported function 'contains' must be a `const` arrow" }],
            name: 'treats a member exposed through a default-exported binding as exported',
            output: "const contains = () => {};\nlet service = shared('service', () => ({ contains }));\n\n\nexport default service;"
        }
    ],
    valid: [
        'function helper() {}',
        'const create = () => helper();\nfunction helper() {}\nexport default { create };',
        'export const create = () => 1;',
        'const VALUE = 1;',
        'function outer() { const inner = () => 1; return inner; }',
        'declare function ambient(): void;',
        'export const arrow = () => this;\nlet x = arguments;',
        // Read during module load before the declaration: hoisting is required
        'let value = early();\nfunction early() { return 1; }\nexport { early, value };',
        'const DEFAULT = make();\nexport function make() { return 1; }',
        'const DEFAULT = build();\nfunction build() { return make(); }\nexport function make() { return 1; }',
        // A reassigned `let` cannot become a `function` declaration
        'let log = () => {};\nlog = console.log;',
        "const contains = () => 1;\nlet service = shared('service', () => ({ contains }));\nexport default service;",
        'const contains = () => 1;\nexport default { other: contains };'
    ]
});
