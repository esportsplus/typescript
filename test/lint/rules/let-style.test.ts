import rule from '../../../src/lint/rules/let-style';
import tester from '../tester';


tester.run('let-style', rule, {
    invalid: [
        {
            code: 'function f() {\n    let a = 1;\n    let b = {\n        c: a\n    };\n    return b;\n}',
            errors: [{ messageId: 'merge' }],
            name: 'merges consecutive lets and aligns continuations',
            output: 'function f() {\n    let a = 1,\n        b = {\n            c: a\n        };\n    return b;\n}'
        },
        {
            code: 'let a = 1;\n\nlet b = {\n    x: 1,\n\n    y: 2\n};',
            errors: [{ messageId: 'merge' }],
            name: 'keeps blank lines inside a shifted declarator empty',
            output: 'let a = 1,\n    b = {\n        x: 1,\n\n        y: 2\n    };'
        },
        {
            code: 'let a = 1;\nlet b = `x\ny`;',
            errors: [{ messageId: 'merge' }],
            name: 'does not move a multi-line template literal',
            output: null
        },
        {
            code: 'let a = 1;\nlet b = 2,\n    c = {\n        d: 1\n    };',
            errors: [{ messageId: 'merge' }],
            name: 'keeps aligned continuation declarators in place',
            output: 'let a = 1,\n    b = 2,\n    c = {\n        d: 1\n    };'
        },
        {
            code: 'let a = 1, b = 2;\nlet c: number;',
            errors: [{ messageId: 'merge' }],
            name: 'merges multi-declarator lets',
            output: 'let a = 1,\n    b = 2,\n    c: number;'
        },
        {
            code: 'let a = 1;\n// keep\nlet b = 2;',
            errors: [{ message: 'Merge consecutive `let` declarations into one comma-separated `let` (not autofixed: move the comment between them first)' }],
            name: 'reports but does not fix across comments',
            output: null
        },
        {
            code: 'function f() {\n\tlet a = 1;\n\tlet b = 2;\n}',
            errors: [{ messageId: 'merge' }],
            name: 'reports but does not fix a tab-indented merge',
            output: null
        },
        {
            code: 'function f() {\n\tlet a = 1,\n\t\tb = 2;\n}',
            errors: [{ messageId: 'align' }],
            name: 'reports but does not fix a tab-indented alignment',
            output: null
        },
        {
            code: 'let a = 1;\nlet f = () => a;\nlet b = 2;\nlet c = 3;',
            errors: [{ messageId: 'merge' }],
            name: 'merges around a function-valued let',
            output: 'let a = 1;\nlet f = () => a;\nlet b = 2,\n    c = 3;'
        },
        {
            code: 'let a = 1,\n      b = 2;',
            errors: [{ message: 'Align `b` with the first name of its `let`' }],
            name: 'aligns a continuation declarator',
            output: 'let a = 1,\n    b = 2;'
        },
        {
            code: 'let a = {\n        b: 1\n    },\n      c = {\n        d: 1\n    };',
            errors: [{ messageId: 'align' }],
            name: 'reports but does not fix a misaligned multi-line declarator',
            output: null
        },
        {
            code: 'class A {\n    static {\n        let a = 1;\n        let b = 2;\n    }\n}',
            errors: [{ messageId: 'merge' }],
            name: 'checks static blocks',
            output: 'class A {\n    static {\n        let a = 1,\n            b = 2;\n    }\n}'
        },
        {
            code: 'namespace N {\n    const A = 1;\n    const B = 2;\n}',
            errors: [{ messageId: 'constGap' }],
            name: 'checks namespace bodies',
            output: 'namespace N {\n    const A = 1;\n\n    const B = 2;\n}'
        },
        {
            code: 'const A = 1, B = 2;',
            errors: [{ messageId: 'oneConst' }],
            name: 'splits multi-declarator consts',
            output: 'const A = 1;\n\nconst B = 2;'
        },
        {
            code: 'export const A = 1, B = 2;',
            errors: [{ messageId: 'oneConst' }],
            name: 'splits exported consts',
            output: 'export const A = 1;\n\nexport const B = 2;'
        },
        {
            code: 'const A = {\n    a: 1\n}, B = 2;',
            errors: [{ messageId: 'oneConst' }],
            name: 'does not split multi-line declarators',
            output: null
        },
        {
            code: 'const A = 1;\nconst B = 2; // b\n// c\nconst C = 3;',
            errors: [{ messageId: 'constGap' }, { messageId: 'constGap' }],
            name: 'separates consts with a blank line',
            output: 'const A = 1;\n\nconst B = 2; // b\n\n// c\nconst C = 3;'
        },
        {
            code: 'function f() {\n    const a = 1;\n    const b = 2;\n}',
            errors: [{ messageId: 'constGap' }],
            name: 'keeps indentation when separating consts',
            output: 'function f() {\n    const a = 1;\n\n    const b = 2;\n}'
        }
    ],
    valid: [
        'let a = 1,\n    b = 2;',
        'let a = 1;\nf(a);\nlet b = 2;',
        'for (let i = 0, n = a.length; i < n; i++) {}',
        'const A = 1;\n\nconst B = 2;',
        'switch (x) {\n    case 1:\n        let a = 1,\n            b = 2;\n}',
        'export let a = 1;\nlet b = 2;',
        'let a = 1;\nlet f = () => a;',
        'let f = function () {};\nlet a = 1;',
        'declare const A: number;\ndeclare const B: number;'
    ]
});
