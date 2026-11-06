import rule from '../../../src/lint/rules/no-existence-only-assertion';
import tester from '../tester';


let test = 'test/a.test.ts';


tester.run('no-existence-only-assertion', rule, {
    invalid: [
        {
            code: "it('loads', () => { expect(load()).toBeDefined(); });",
            errors: [{ message: 'Every assertion in this test is existence-only; assert the specific value, transition or error' }],
            filename: test
        },
        {
            code: "test('loads', async () => { let x = await load(); expect(x).toBeTruthy(); expect(x.a).not.toBeNull(); expect(x.b).not.toBeUndefined(); });",
            errors: 1,
            filename: test
        },
        { code: "it.each([1, 2])('case %s', (n) => { expect(f(n)).toBeDefined(); });", errors: 1, filename: test },
        { code: "it.only('x', () => { [1].forEach((n) => { expect(f(n)).toBeTruthy(); }); });", errors: 1, filename: test },
        { code: "it('x', async () => { await expect(load()).resolves.toBeDefined(); });", errors: 1, filename: test }
    ],
    valid: [
        { code: "it('loads', () => { expect(load()).toBeDefined(); });", filename: 'src/a.ts' },
        { code: "it('loads', () => { expect(load()).toBeDefined(); expect(load().a).toBe(1); });", filename: test },
        { code: "it('loads', () => { expect(load()).toEqual({ a: 1 }); });", filename: test },
        { code: "it('x', () => { expect(x).not.toBeDefined(); });", filename: test },
        { code: "it('x', () => { expect(a === b).toBeTruthy(); });", filename: test },
        { code: "it('x', () => { expect(!flag).toBeTruthy(); });", filename: test },
        { code: "it('x', () => { expect(x).toBeTruthy(); assert.equal(x.a, 1); });", filename: test },
        { code: "it('x', () => { run(); });", filename: test },
        { code: "function helper() { expect(x).toBeDefined(); }", filename: test }
    ]
});
