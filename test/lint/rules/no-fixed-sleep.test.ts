import rule from '../../../src/lint/rules/no-fixed-sleep';
import tester from '../tester';


let test = 'test/a.test.ts';


tester.run('no-fixed-sleep', rule, {
    invalid: [
        {
            code: 'await new Promise((r) => setTimeout(r, 50));',
            errors: [{ message: 'Fixed 50ms sleep: wait on the condition instead (poll it with a waitFor-style helper and a timeout)' }],
            filename: test
        },
        { code: 'await new Promise((resolve) => { setTimeout(resolve, 2 * 1000); });', errors: [{ message: /Fixed 2000ms/ }], filename: test },
        { code: "import { setTimeout } from 'timers/promises';\nawait setTimeout(10);", errors: 1, filename: test },
        { code: 'await sleep(100);', errors: 1, filename: test },
        { code: 'await utils.delay(100 + 50);', errors: [{ message: /Fixed 150ms/ }], filename: 'test/helpers/wait.ts' }
    ],
    valid: [
        { code: 'await sleep(100);', filename: 'src/a.ts' },
        { code: 'await sleep(ms);', filename: test },
        { code: 'await new Promise((r) => setTimeout(r, timeout));', filename: test },
        { code: 'await new Promise((r) => setImmediate(r));', filename: test },
        { code: 'await waitFor(() => ready, { timeout: 1000 });', filename: test }
    ]
});
