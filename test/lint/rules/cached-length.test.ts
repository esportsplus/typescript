import rule from '../../../src/lint/rules/cached-length';
import tester from '../tester';


tester.run('cached-length', rule, {
    invalid: [
        {
            code: 'for (let i = 0; i < arr.length; i++) { total += arr[i]; }',
            errors: [{ message: 'Cache `arr.length` in the loop header (`n = arr.length`) and compare against `n`' }],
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
            errors: [{ message: 'Cache `b.length` in the loop header (`m = b.length`) and compare against `m`' }],
            name: 'picks m when n is taken',
            output: 'for (let i = 0, n = a.length; i < n; i++) { for (let j = 0, m = b.length; j < m; j++) { x = b[j]; } }'
        },
        {
            code: 'for (var i = 0; i < arr.length; i++) { x = typeof arr[i]; }',
            errors: 1,
            name: 'fixes a var header and ignores non-delete unary operators',
            output: 'for (var i = 0, n = arr.length; i < n; i++) { x = typeof arr[i]; }'
        },
        {
            code: 'let n = 1;\nfor (let i = 0, m = 2; i < arr.length; i++) { x = i + n + m; }',
            errors: [{ message: 'Cache `arr.length` in the loop header under a free name (`n` and `m` are taken)' }],
            name: 'does not fix when n and m are both taken',
            output: null
        }
    ],
    valid: [
        // The body may change the length (call, reassignment, worklist), or the header declares nothing
        'for (let i = 0; i < queue.length; i++) { queue[i](); }',
        'for (let i = 0; i < queue.length; i++) { queue.push(i); }',
        'for (let i = 0; i < arr.length; i++) { arr = next; }',
        'for (let i = 0; i < arr.length; i++) { arr.length--; }',
        'for (let i = 0; i < get().length; i++) { x = i; }',
        'let i = 0;\nfor (; i < arr.length; i++) { x = i; }',
        'async function f() { for (let i = 0; i < arr.length; i++) { await arr[i]; } }',
        'for (let i = 0; i < arr.length; i++) { x = new Item(arr[i]); }',
        'for (let i = 0; i < arr.length; i++) { x = tag`${arr[i]}`; }',
        'for (let i = 0; i < arr.length; i++) { delete arr[i]; }',
        'function* f() { for (let i = 0; i < arr.length; i++) { yield arr[i]; } }',
        'for (const i = 0; i < arr.length;) { x = i; }',
        'for (let i = 0, n = arr.length; i < n; i++) {}',
        'for (let i = arr.length - 1; i >= 0; i--) {}',
        'for (let i = 0; i < 10; i++) {}',
        'for (let i = 0; i < arr[key]; i++) {}',
        'while (i < arr.length) { i++; }'
    ]
});
