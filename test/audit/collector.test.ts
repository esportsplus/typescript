import { afterEach, describe, expect, it } from 'vitest';
import { connect, install } from '~/audit/collector';
import { createFixtureDir } from '../cli/fixtures';
import { pathToFileURL } from 'url';

import fs from 'fs';
import path from 'path';

import type { Take } from '~/audit/collector';
import type { ScriptCoverage } from '~/audit/v8';


type Listener = (context: { task: { id: string } }) => Promise<void>;


const ROOT = path.resolve('/project');


let dirs: string[] = [];


function script(url: string, count: number): ScriptCoverage {
    return { functions: [{ ranges: [{ count, endOffset: 10, startOffset: 0 }] }], url };
}

// Installs the collector on captured hooks; `takes` are what successive coverage takes return
function setup(env: Record<string, string | undefined>, takes: ScriptCoverage[][]) {
    let output = createFixtureDir('.fixture-audit-collector-'),
        file = path.join(output, 'worker.jsonl'),
        hooks: { after?: Listener; before?: Listener } = {},
        take: Take = () => Promise.resolve(takes.shift() ?? []);

    dirs.push(output);
    install({ afterEach: (fn) => { hooks.after = fn; }, beforeEach: (fn) => { hooks.before = fn; } }, take, { env, file, output, root: ROOT });

    return { file, hooks: hooks as Required<typeof hooks>, output };
}


afterEach(() => {
    for (let dir of dirs.splice(0)) {
        fs.rmSync(dir, { force: true, recursive: true });
    }
});


describe('audit collector — connect', () => {
    it('opens one coverage session per registry, however many setup files ask', async () => {
        let opened = 0,
            registry = {},
            open = (): Promise<Take> => {
                opened++;

                return Promise.resolve(() => Promise.resolve([]));
            };

        let [first, second] = await Promise.all([connect(registry, open), connect(registry, open)]);

        expect(opened).toBe(1);
        expect(second).toBe(first);
    });
});

describe('audit collector — install', () => {
    it("appends one line per test holding only the project's scripts that ran during it", async () => {
        let own = pathToFileURL(path.join(ROOT, 'src/a.ts')).href,
            { file, hooks } = setup({}, [
                [script(own, 9)],
                [
                    script(own, 1),
                    script(pathToFileURL(path.join(ROOT, 'src/idle.ts')).href, 0),
                    script(pathToFileURL(path.join(ROOT, 'node_modules/x/index.js')).href, 1),
                    script('node:fs', 1)
                ]
            ]);

        await hooks.before({ task: { id: 't1' } });
        await hooks.after({ task: { id: 't1' } });

        expect(fs.readFileSync(file, 'utf8')).toBe(JSON.stringify({ id: 't1', scripts: { [own]: [[0, 10, 1]] } }) + '\n');
    });

    it("points NODE_V8_COVERAGE at the test's own directory while it runs, then removes it", async () => {
        let env: Record<string, string | undefined> = {},
            { hooks, output } = setup(env, []);

        await hooks.before({ task: { id: 't2' } });

        expect(env.NODE_V8_COVERAGE).toBe(path.join(output, 'children', 't2'));

        await hooks.after({ task: { id: 't2' } });

        expect('NODE_V8_COVERAGE' in env).toBe(false);
    });

    it('restores a NODE_V8_COVERAGE the worker already had', async () => {
        let env: Record<string, string | undefined> = { NODE_V8_COVERAGE: '/outer' },
            { hooks } = setup(env, []);

        await hooks.before({ task: { id: 't3' } });
        await hooks.after({ task: { id: 't3' } });

        expect(env.NODE_V8_COVERAGE).toBe('/outer');
    });
});
