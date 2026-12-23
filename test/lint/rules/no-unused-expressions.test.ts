import rule from '../../../src/lint/rules/no-unused-expressions';
import tester from '../tester';


const ERROR = [{ message: 'Expected an assignment, a call or a property read; this expression does nothing' }];


tester.run('no-unused-expressions', rule, {
    invalid: [
        'value;',
        '1 + state.count;',
        'state.count === 1;',
        '!state.count;',
        'ready && start();',
        'shift ? outdent() : indent();',
        'a.b, c.d;',
        '() => {};',
        'value!;',
        '`text`;',
        // A matcher that was never called
        'expect(value).toBe;',
        'expect(value).not.toBe;'
    ].map((code) => ({ code, errors: ERROR })),
    valid: [
        '\'use strict\';',
        'run();',
        'run?.();',
        'new Thing();',
        'count = 1;',
        'count++;',
        'delete state.count;',
        'void run();',
        'import(\'./x\');',
        'async function f() { await run(); }',
        'function* f() { yield 1; }',
        // Reads that subscribe a reactive effect
        'state.count;',
        'state[key];',
        'state?.count;',
        'model.layout!.root;',
        'this.state.count;',
        '(state as State).count;'
    ]
});
