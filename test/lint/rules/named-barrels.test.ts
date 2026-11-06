import rule from '../../../src/lint/rules/named-barrels';
import tester from '../tester';


tester.run('named-barrels', rule, {
    invalid: [
        { code: "export * from './a';", errors: [{ message: "Re-export the names from './a' explicitly instead of `export *`" }], filename: 'src/index.ts' },
        { code: "export type * from './types';", errors: 1, filename: 'src/compiler/index.ts' },
        { code: "export * from './a';", errors: 1, filename: 'lib/index.mjs' }
    ],
    valid: [
        { code: "export { a, b } from './a';", filename: 'src/index.ts' },
        { code: "export * as ts from './ts';", filename: 'src/index.ts' },
        { code: "export * from './a';", filename: 'src/a.ts' }
    ]
});
