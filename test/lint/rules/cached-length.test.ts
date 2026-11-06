import rule from '../../../src/lint/rules/cached-length';
import tester from '../tester';


tester.run('cached-length', rule, {
    invalid: [
        {
            code: 'for (let i = 0; i < arr.length; i++) { total += arr[i]; }',
            errors: [{ message: 'Cache `arr.length` in the loop header (`let i = 0, n = arr.length; i < n`)' }],
            name: 'caches an identifier',
            output: 'for (let i = 0, n = arr.length; i < n; i++) { total += arr[i]; }'
        },
        {
            code: 'for (let i = 1; i <= this.items.length; i++) { this.items[i] = 0; }',
            errors: 1,
            name: 'caches a member chain',
            output: 'for (let i = 1, n = this.items.length; i <= n; i++) { this.items[i] = 0; }'
        },
        {
            code: 'for (let i = 0, n = a.length; i < n; i++) { for (let j = 0; j < b.length; j++) { x = b[j]; } }',
            errors: 1,
            name: 'picks m when n is taken',
            output: 'for (let i = 0, n = a.length; i < n; i++) { for (let j = 0, m = b.length; j < m; j++) { x = b[j]; } }'
        },
        {
            code: 'for (let i = 0; i < queue.length; i++) { queue[i](); }',
            errors: 1,
            name: 'does not fix a loop whose body calls out (the array may grow)',
            output: null
        },
        {
            code: 'for (let i = 0; i < arr.length; i++) { arr = next; }',
            errors: 1,
            name: 'does not fix a loop that reassigns the array',
            output: null
        },
        {
            code: 'for (let i = 0; i < arr.length; i++) { arr.length--; }',
            errors: 1,
            name: 'does not fix a loop that changes the length',
            output: null
        },
        {
            code: 'for (let i = 0; i < get().length; i++) { x = i; }',
            errors: 1,
            name: 'does not fix a computed object',
            output: null
        },
        {
            code: 'let i = 0;\nfor (; i < arr.length; i++) { x = i; }',
            errors: 1,
            name: 'does not fix without a declaration in the header',
            output: null
        },
        ...[
            ['await', 'async function f() { for (let i = 0; i < arr.length; i++) { await arr[i]; } }'],
            ['new', 'for (let i = 0; i < arr.length; i++) { x = new Item(arr[i]); }'],
            ['a tagged template', 'for (let i = 0; i < arr.length; i++) { x = tag`${arr[i]}`; }'],
            ['delete', 'for (let i = 0; i < arr.length; i++) { delete arr[i]; }'],
            ['yield', 'function* f() { for (let i = 0; i < arr.length; i++) { yield arr[i]; } }'],
            ['a const header', 'for (const i = 0; i < arr.length;) { x = i; }']
        ].map(([what, code]) => ({ code, errors: 1, name: `does not fix a loop with ${what}`, output: null })),
        {
            code: 'for (var i = 0; i < arr.length; i++) { x = typeof arr[i]; }',
            errors: 1,
            name: 'fixes a var header and ignores non-delete unary operators',
            output: 'for (var i = 0, n = arr.length; i < n; i++) { x = typeof arr[i]; }'
        },
        {
            code: 'let n = 1;\nfor (let i = 0, m = 2; i < arr.length; i++) { x = i + n + m; }',
            errors: 1,
            name: 'does not fix when n and m are both taken',
            output: null
        }
    ],
    valid: [
        'for (let i = 0, n = arr.length; i < n; i++) {}',
        'for (let i = arr.length - 1; i >= 0; i--) {}',
        'for (let i = 0; i < 10; i++) {}',
        'for (let i = 0; i < arr[key]; i++) {}',
        'while (i < arr.length) { i++; }'
    ]
});
