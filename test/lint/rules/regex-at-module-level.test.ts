import rule from '../../../src/lint/rules/regex-at-module-level';
import tester from '../tester';


tester.run('regex-at-module-level', rule, {
    invalid: [
        { code: 'function f(s) { return /a+/g.test(s); }', errors: [{ message: 'Move regex /a+/g to a module-level constant' }] },
        { code: 'let f = (s) => s.replace(/\\\\/g, "/");', errors: 1 },
        { code: 'class A { m() { return /x/; } }', errors: 1 }
    ],
    valid: [
        'const PATTERN = /a+/g;\nfunction f(s) { return PATTERN.test(s); }',
        'class A { static PATTERN = /x/; }',
        'function f(s) { return new RegExp(s); }'
    ]
});
