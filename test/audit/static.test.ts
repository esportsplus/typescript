import { afterEach, describe, expect, it } from 'vitest';
import { createFixtureDir } from '../cli/fixtures';
import { inspect } from '~/audit/static';

import fs from 'fs';
import path from 'path';


let dirs: string[] = [];


// Inspects `source` as the one test file of a throwaway project; returns each test's reason codes by name
function reasons(source: string): Record<string, string[]> {
    let root = createFixtureDir('.fixture-audit-static-'),
        file = path.join(root, 'subject.spec.ts').replaceAll('\\', '/'),
        out: Record<string, string[]> = {};

    dirs.push(root);
    fs.writeFileSync(file, source);

    for (let entry of inspect([file], root)) {
        out[entry.name] = entry.reasons.map((reason) => reason.code);
    }

    return out;
}


afterEach(() => {
    for (let dir of dirs.splice(0)) {
        fs.rmSync(dir, { force: true, recursive: true });
    }
});


describe('audit static — assertions', () => {
    it('flags a test with no assertion and passes one that pins a value', () => {
        let found = reasons(`
            it('asserts nothing', () => { add(1, 2); });
            it('pins a value', () => { expect(add(1, 2)).toBe(3); });
        `);

        expect(found).toEqual({ 'asserts nothing': ['no-assertions'], 'pins a value': [] });
    });

    it('flags a test whose every assertion is existence or shape only', () => {
        let found = reasons(`
            it('checks existence', () => {
                expect(add(1, 2)).toBeDefined();
                expect([add(1, 2)]).toHaveLength(1);
                expect(() => add(1, 2)).not.toThrow();
                expect(() => add()).toThrow();
                expect({ a: add(1, 2) }).toHaveProperty('a');
            });
            it('mixes in a value', () => {
                expect(add(1, 2)).toBeTruthy();
                expect(add(1, 2)).toBe(3);
            });
        `);

        expect(found).toEqual({ 'checks existence': ['existence-only'], 'mixes in a value': [] });
    });

    it("follows assertions into the file's own helpers and trusts unresolved assert helpers", () => {
        let found = reasons(`
            function expectSum(a, b, sum) { expect(add(a, b)).toBe(sum); }
            it('asserts through a local helper', () => { expectSum(1, 2, 3); });
            it('asserts through an imported helper', () => { assertSorted([1, 2]); });
            it('calls a helper that asserts nothing', () => { setup(); });
            function setup() { return add(0, 0); }
        `);

        expect(found).toEqual({
            'asserts through a local helper': [],
            'asserts through an imported helper': [],
            'calls a helper that asserts nothing': ['no-assertions']
        });
    });

    it('reads node:assert: a condition or an equality pins a value, a bare ok only existence', () => {
        let found = reasons(`
            it('asserts a condition', () => { assert(add(1, 2) === 3); });
            it('asserts equality', () => { assert.equal(add(1, 2), 3); });
            it('asserts truthiness', () => { assert.ok(add(1, 2)); });
        `);

        expect(found).toEqual({ 'asserts a condition': [], 'asserts equality': [], 'asserts truthiness': ['existence-only'] });
    });

    it('treats ruling out null or undefined as existence, and ruling out a value as a value', () => {
        let found = reasons(`
            it('rules out nothing', () => {
                expect(find()).not.toBe(null);
                expect(find()).not.toBe(undefined);
            });
            it('rules out a literal', () => { expect(find()).not.toBe(5); });
            it('rules out a binding', () => { expect(find()).not.toBe(previous); });
            it('rules out an element', () => { expect(list()).not.toContain('x'); });
        `);

        expect(found).toEqual({
            'rules out a binding': [],
            'rules out a literal': [],
            'rules out an element': [],
            'rules out nothing': ['existence-only']
        });
    });

    it('counts expect.soft as an assertion, and no other call chain', () => {
        let found = reasons(`
            it('asserts softly', () => { expect.soft(add(1, 2)).toBe(3); });
            it('chains builders', () => { builder.with(1).build(); config.sub.with(2).build(); make()(3); });
        `);

        expect(found).toEqual({ 'asserts softly': [], 'chains builders': ['no-assertions'] });
    });
});

describe('audit static — change detectors', () => {
    it("flags an assertion on text read from the project's src, by read or by ?raw import", () => {
        let found = reasons(`
            import source from '../src/math.ts?raw';
            import { readFileSync } from 'fs';
            it('reads its source', () => {
                let text = readFileSync('src/math.ts', 'utf8');
                expect(text).toContain('a + b');
            });
            it('imports its source raw', () => { expect(source).toContain('export'); });
            it('reads a fixture', () => {
                let text = readFileSync('fixtures/src/input.ts', 'utf8');
                expect(compile(text)).toBe('ok');
            });
            it('reads its source inline', () => { expect(readFileSync('src/math.ts', 'utf8')).toContain('+'); });
            it('reads its source through a helper', () => { expect(loadSource()).toContain('+'); });
            function loadSource() {
                let text = readFileSync('src/math.ts', 'utf8');
                return text;
            }
        `);

        expect(found).toEqual({
            'imports its source raw': ['source-text'],
            'reads a fixture': [],
            'reads its source': ['source-text'],
            'reads its source inline': ['source-text'],
            'reads its source through a helper': ['source-text']
        });
    });

    it('flags snapshots and multi-line exact text, not a one-line exact value', () => {
        let found = reasons(`
            it('snapshots', () => { expect(render()).toMatchSnapshot(); });
            it('pins rendered lines', () => { expect(render()).toBe('a\\nb\\nc'); });
            it('pins one line', () => { expect(render()).toBe('a'); });
            it('pins a raw block', () => { expect(render()).toBe(\`a
b
c\`); });
            it('pins a template', () => { expect(render(x)).toEqual(\`a
\${x}
c\`); });
        `);

        expect(found).toEqual({
            'pins a raw block': ['exact-output'],
            'pins a template': ['exact-output'],
            'pins one line': [],
            'pins rendered lines': ['exact-output'],
            'snapshots': ['exact-output']
        });
    });
});

describe('audit static — doubles, timing, status', () => {
    it('flags vi.mock of an owned module for the whole file and vi.doMock only where it runs', () => {
        let found = reasons(`
            vi.mock('./src/logger');
            vi.mock('node:fs');
            it('runs under the hoisted mock', () => { expect(log()).toBe(1); });
            it('mocks inside', () => { vi.doMock('~/thing'); expect(log()).toBe(2); });
        `);

        let forms = reasons(`
            vitest.mock(import('./src/store'));
            vi.mock(modulePath);
            it('runs under an import-form mock', () => { expect(log()).toBe(3); });
        `);

        expect(found).toEqual({ 'mocks inside': ['owned-mock'], 'runs under the hoisted mock': ['owned-mock'] });
        expect(forms).toEqual({ 'runs under an import-form mock': ['owned-mock'] });
    });

    it('flags a straight-line fixed sleep, not a polling loop or fake timers', () => {
        let found = reasons(`
            function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
            it('waits a fixed time', async () => { await sleep(50); expect(ready()).toBe(true); });
            it('awaits a promised timer', async () => { await setTimeout(20); expect(ready()).toBe(true); });
            it('polls a condition', async () => {
                while (!ready()) { await sleep(10); }
                expect(ready()).toBe(true);
            });
        `);

        let faked = reasons(`
            vi.useFakeTimers();
            it('advances a fake timer', () => { setTimeout(tick, 100); expect(ticks()).toBe(0); });
        `);

        expect(found).toEqual({ 'awaits a promised timer': ['sleep'], 'polls a condition': [], 'waits a fixed time': ['sleep'] });
        expect(faked).toEqual({ 'advances a fake timer': [] });
    });

    it('flags skipped and todo tests, a skip inherited from the suite included', () => {
        let found = reasons(`
            it.skip('is skipped', () => { expect(add(3, 3)).toBe(6); });
            it.todo('is planned');
            describe.skip('a skipped suite', () => {
                it('inherits the skip', () => { expect(add(4, 4)).toBe(8); });
            });
            const fixture = test.extend({});
            fixture('runs as an extended test', () => { expect(add(7, 7)).toBe(14); });
        `);

        expect(found).toEqual({
            'inherits the skip': ['skipped'],
            'is planned': ['todo'],
            'is skipped': ['skipped'],
            'runs as an extended test': []
        });
    });
});

describe('audit static — call sites', () => {
    it('finds tests in plain suites under any name, option or function form, past calls that are not tests', () => {
        let found = reasons(`
            const shared = make();
            table['x']('y');
            const expectDouble = (n) => { expect(n * 2).toBe(4); };
            describe('a suite', () => {
                it(\`backticked\`, () => { expectDouble(2); });
                it(caseName, function () { expect(add(8, 8)).toBe(16); });
                it('takes options', { timeout: 5 }, () => { expect(add(9, 9)).toBe(18); });
            });
        `);

        expect(found).toEqual({ 'backticked': [], 'caseName': [], 'takes options': [] });
    });
});

describe('audit static — duplicates', () => {
    it('flags verbatim copies of a body and names the other copy, not copies with other inputs', () => {
        let root = createFixtureDir('.fixture-audit-static-'),
            first = path.join(root, 'a.spec.ts').replaceAll('\\', '/'),
            second = path.join(root, 'b.spec.ts').replaceAll('\\', '/');

        dirs.push(root);
        fs.writeFileSync(first, `it('copy one', () => { expect(add(5, 5)).toBe(10); });\n`);
        fs.writeFileSync(second, `\nit('copy two', () => {\n    expect(add(5, 5)).toBe(10);\n});\nit('other input', () => { expect(add(6, 5)).toBe(11); });\n`);

        let found = inspect([first, second], root).map((entry) => [entry.name, entry.reasons]);

        expect(found).toEqual([
            ['copy one', [{ code: 'duplicate', detail: 'same body as b.spec.ts:2' }]],
            ['copy two', [{ code: 'duplicate', detail: 'same body as a.spec.ts:1' }]],
            ['other input', []]
        ]);
    });
});
