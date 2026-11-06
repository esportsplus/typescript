import rule from '../../../src/lint/rules/error-prefix';
import tester from '../tester';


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
            output: 'throw new Error(`@esportsplus/typescript: ${PACKAGE_NAME} failed`);'
        },
        {
            code: 'throw new Error(`${OTHER}: failed`);',
            errors: 1,
            filename: 'src/a.ts',
            output: 'throw new Error(`@esportsplus/typescript: ${OTHER}: failed`);'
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
        { code: "throw new TypeError('not checked');", filename: 'src/a.ts' },
        { code: 'throw new Error(404);', filename: 'src/a.ts' }
    ]
});
