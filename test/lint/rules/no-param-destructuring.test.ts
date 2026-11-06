import rule from '../../../src/lint/rules/no-param-destructuring';
import tester from '../tester';


let error = { message: 'Do not destructure parameters; take the value and read its properties explicitly' };


tester.run('no-param-destructuring', rule, {
    invalid: [
        { code: 'function f({ uuid }) { return uuid; }', errors: [error], filename: 'src/a.ts' },
        { code: 'let f = ([a, b]) => a + b;', errors: [error], filename: 'src/a.ts' },
        { code: 'let f = function ({ a } = {}) { return a; };', errors: [error], filename: 'src/a.ts' },
        { code: 'let f = (...[a]) => a;', errors: [error], filename: 'src/a.ts' },
        { code: 'class A { constructor(x, { y }) {} }', errors: [error], filename: 'src/a.ts' }
    ],
    valid: [
        { code: 'function f(data) { return data.uuid; }', filename: 'src/a.ts' },
        { code: 'let { port1, port2 } = new MessageChannel();', filename: 'src/a.ts' },
        { code: 'class A { constructor(private a: number, b = 1, ...rest: number[]) {} }', filename: 'src/a.ts' },
        { code: 'let f = ({ a }) => a;', filename: 'test/a.test.ts' },
        { code: 'let f = ({ a }) => a;', filename: 'src/a.spec.ts' }
    ]
});
