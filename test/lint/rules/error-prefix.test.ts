import { afterAll, it } from 'vitest';
import rule from '../../../src/lint/rules/error-prefix';
import tester from '../tester';

import fs from 'fs';
import os from 'os';
import path from 'path';


tester.run('error-prefix', rule, {
    invalid: [
        {
            code: "throw new Error('route is undefined');",
            errors: [{ message: "Error message must start with '@esportsplus/typescript: '" }],
            filename: 'src/a.ts',
            output: "throw new Error('@esportsplus/typescript: route is undefined');"
        },
        {
            code: 'let e = new Error(`bad ${value}`);',
            errors: 1,
            filename: 'src/a.ts',
            output: 'let e = new Error(`@esportsplus/typescript: bad ${value}`);'
        },
        {
            code: "throw new Error('bad ' + value);",
            errors: 1,
            filename: 'src/a.ts',
            output: "throw new Error('@esportsplus/typescript: bad ' + value);"
        },
        {
            code: 'throw new Error(`${PACKAGE_NAME} failed`);',
            errors: 1,
            filename: 'src/a.ts',
            name: 'does not fix a template led by an expression',
            output: null
        },
        {
            code: 'throw new Error(`${PREFIX}: failed`);',
            errors: 1,
            filename: 'src/a.ts',
            name: 'does not fix a template whose expression may already be the prefix',
            output: null
        },
        {
            code: "throw Error('called without new');",
            errors: 1,
            filename: 'src/a.ts',
            output: "throw Error('@esportsplus/typescript: called without new');"
        },
        ...['EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError'].map((type) => ({
            code: `throw new ${type}('bad');`,
            errors: 1,
            filename: 'src/a.ts',
            name: `checks ${type}`,
            output: `throw new ${type}('@esportsplus/typescript: bad');`
        })),
        {
            code: "throw new AggregateError(errors, 'many failed');",
            errors: 1,
            filename: 'src/a.ts',
            name: 'reads the AggregateError message from the second argument',
            output: "throw new AggregateError(errors, '@esportsplus/typescript: many failed');"
        },
        {
            code: "throw new Error('@esportsplus/typescript: wrong package');",
            errors: [{ message: "Error message must start with 'mini-pkg: '" }],
            filename: 'test/fixtures/node_modules/mini-pkg/lib/a.ts',
            output: "throw new Error('mini-pkg: @esportsplus/typescript: wrong package');"
        }
    ],
    valid: [
        { code: "throw new Error('@esportsplus/typescript: route is undefined');", filename: 'src/a.ts' },
        { code: 'throw new Error(`@esportsplus/typescript: bad ${value}`);', filename: 'src/a.ts' },
        { code: 'throw new Error(`${PACKAGE_NAME}: bad ${value}`);', filename: 'src/a.ts' },
        { code: "throw new Error('mini-pkg: bad');", filename: 'test/fixtures/node_modules/mini-pkg/lib/a.ts' },
        { code: 'throw new Error(message);', filename: 'src/a.ts' },
        { code: 'throw new Error();', filename: 'src/a.ts' },
        { code: "throw new TypeError('@esportsplus/typescript: checked');", filename: 'src/a.ts' },
        { code: "throw new AggregateError(['not a message']);", filename: 'src/a.ts' },
        { code: "throw new Custom('not checked');", filename: 'src/a.ts' },
        { code: "throw errors.Error('not checked');", filename: 'src/a.ts' },
        { code: 'throw new Error(404);', filename: 'src/a.ts' }
    ]
});


// package.json files the lookup must skip on its way up to `outer`
let root = fs.mkdtempSync(path.join(os.tmpdir(), 'error-prefix-'));

fs.writeFileSync(path.join(root, 'package.json'), '{"name":"outer"}');

fs.mkdirSync(path.join(root, 'renamed'));
fs.writeFileSync(path.join(root, 'renamed', 'package.json'), '{"name":"before"}');

for (let [directory, content] of [['empty', '{"name":""}'], ['malformed', '{'], ['nameless', '{"version":"1.0.0"}'], ['null', 'null'], ['numeric', '{"name":5}']]) {
    fs.mkdirSync(path.join(root, directory));
    fs.writeFileSync(path.join(root, directory, 'package.json'), content);
}

afterAll(() => {
    fs.rmSync(root, { force: true, recursive: true });
});

tester.run('error-prefix lookup', rule, {
    invalid: ['empty', 'malformed', 'nameless', 'null', 'numeric'].map((directory) => ({
        code: "throw new Error('x');",
        errors: [{ message: "Error message must start with 'outer: '" }],
        filename: path.join(root, directory, 'a.ts'),
        name: `skips a ${directory} package.json`,
        output: "throw new Error('outer: x');"
    })),
    valid: [
        { code: "throw new Error('x');", filename: path.join(path.parse(root).root, 'no-package-anywhere', 'a.ts'), name: 'is off without a package.json' }
    ]
});

// The name is read per file, so renaming a package mid-process is picked up rather than served stale
tester.run('error-prefix before rename', rule, {
    invalid: [{
        code: "throw new Error('x');",
        errors: [{ message: "Error message must start with 'before: '" }],
        filename: path.join(root, 'renamed', 'a.ts'),
        output: "throw new Error('before: x');"
    }],
    valid: []
});

it('renames the package', () => {
    fs.writeFileSync(path.join(root, 'renamed', 'package.json'), '{"name":"after"}');
});

tester.run('error-prefix after rename', rule, {
    invalid: [{
        code: "throw new Error('x');",
        errors: [{ message: "Error message must start with 'after: '" }],
        filename: path.join(root, 'renamed', 'a.ts'),
        output: "throw new Error('after: x');"
    }],
    valid: []
});
