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
            code: 'let value = early();\nfunction early() { return 1; }\nexport { early, value };',
            errors: 1,
            name: 'does not fix a function called before its declaration',
            output: null
        },
        {
            code: 'export default function () {}',
            errors: [{ message: "Exported function 'default' must be a `const` arrow" }],
            name: 'reports an anonymous default export',
            output: null
        }
    ],
    valid: [
        'function helper() {}',
        'const create = () => helper();\nfunction helper() {}\nexport default { create };',
        'export const create = () => 1;',
        'const VALUE = 1;',
        'function outer() { const inner = () => 1; return inner; }',
        'declare function ambient(): void;',
        'export const arrow = () => this;\nlet x = arguments;'
    ]
});
