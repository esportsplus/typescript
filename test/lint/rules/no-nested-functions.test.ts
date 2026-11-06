import rule from '../../../src/lint/rules/no-nested-functions';
import tester from '../tester';


tester.run('no-nested-functions', rule, {
    invalid: [
        {
            code: 'function outer() {\n    function inner() {\n        a();\n        b();\n        c();\n    }\n    inner();\n}',
            errors: [{ message: "Move nested function 'inner' to module level and pass what it closes over as parameters" }],
            name: 'reports a named nested function'
        },
        {
            code: 'const outer = () => {\n    let run = () => {\n        a();\n        b();\n        c();\n    };\n    run();\n};',
            errors: 1,
            name: 'reports a multi-statement local arrow'
        },
        {
            code: 'class A {\n    method() {\n        let run = function () {\n            a();\n            b();\n            c();\n        };\n        run();\n    }\n}',
            errors: 1,
            name: 'reports inside a method'
        }
    ],
    valid: [
        'function outer() {\n    function inner() {\n        a();\n        b();\n        c();\n    }\n    return inner;\n}',
        'function outer() {\n    let run = () => {\n        a();\n        b();\n        c();\n    };\n    list.forEach(run);\n}',
        'function outer() {\n    let run = () => {\n        a();\n        b();\n        c();\n    };\n    return { run };\n}',
        'function outer() {\n    function get(k) { return map.get(k); }\n    get(1);\n}',
        'function outer() {\n    let wrap = () => {\n        a();\n        b();\n    };\n    wrap();\n}',
        'function outer() {\n    let one = () => {\n        if (x) {\n            a();\n            b();\n        }\n    };\n    one();\n}',
        'function outer() {\n    list.map((x) => {\n        a(x);\n        b(x);\n        c(x);\n    });\n}',
        'function outer() {\n    let run = () => {\n        a();\n        b();\n        c();\n    };\n    return () => run;\n}',
        'function top() {\n    a();\n    b();\n    c();\n}'
    ]
});
