import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFixtureDir } from '../cli/fixtures';
import { main, run } from '~/audit/audit';

import fs from 'fs';
import path from 'path';

import type { Finding, Report } from '~/audit/types';


const PROJECT: Record<string, string> = {
    'child.spec.ts': [
        `import { execFileSync } from 'child_process';`,
        `import { expect, it } from 'vitest';`,
        `import path from 'path';`,
        ``,
        `it('triples in a subprocess', () => {`,
        `    let out = execFileSync(process.execPath, [path.join(import.meta.dirname, 'src/child.mjs'), '2'], { encoding: 'utf8' });`,
        ``,
        `    expect(out).toBe('6');`,
        `});`
    ].join('\n'),
    'math.spec.ts': [
        `import { add, sign } from './src/math';`,
        `import { expect, it } from 'vitest';`,
        ``,
        `it('adds', () => { expect(add(1, 2)).toBe(3); });`,
        `it('adds again', () => { expect(add(2, 2)).toBe(4); });`,
        `it('signs negatives', () => { expect(sign(-1)).toBe('negative'); });`,
        `it('signs positives', () => { expect(sign(1)).toBe('positive'); });`
    ].join('\n'),
    'src/child.mjs': `function triple(n) {\n    return n * 3;\n}\n\nprocess.stdout.write(String(triple(Number(process.argv[2]))));\n`,
    'src/math.ts': [
        `export function add(a: number, b: number): number {`,
        `    return a + b;`,
        `}`,
        ``,
        `export function sign(n: number): string {`,
        `    if (n < 0) {`,
        `        return 'negative';`,
        `    }`,
        ``,
        `    return 'positive';`,
        `}`
    ].join('\n')
};


let root: string;


function byName(report: Report): Record<string, string[]> {
    let out: Record<string, string[]> = {};

    for (let finding of report.findings) {
        out[finding.name] = finding.reasons.map((reason) => reason.code);
    }

    return out;
}

// A throwaway project holding `files`; the caller removes it
function fixture(files: Record<string, string>): string {
    let dir = createFixtureDir('.fixture-audit-');

    for (let [file, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), content);
    }

    return dir;
}

async function audit(...argv: string[]): Promise<Report> {
    let result = await run(['--json', ...argv], root);

    expect(result.code).toBe(0);

    return JSON.parse(result.output) as Report;
}

// A fresh run re-measures durations, and a load spike can make the set cover keep the other of two
// equally covering tests
function unweighted(report: Report): Record<string, string[]> {
    let out = byName(report);

    for (let name in out) {
        out[name] = out[name]!.filter((code) => code !== 'set-cover-drop');
    }

    return out;
}


beforeAll(() => {
    root = fixture(PROJECT);
});

afterAll(() => {
    fs.rmSync(root, { force: true, recursive: true });
});


describe('audit — redundancy', { timeout: 120_000 }, () => {
    // `signs …` each own one branch and `triples …` owns code only its subprocess runs, so neither is flagged
    it('flags only the two tests covering the same function, dropping exactly one of them', async () => {
        let report = await audit('--no-cache'),
            found = byName(report);

        expect(Object.keys(found).sort()).toEqual(['adds', 'adds again']);
        expect([found['adds'], found['adds again']].filter((codes) => codes.includes('set-cover-drop'))).toHaveLength(1);
        expect(found['adds']).toContain('redundant');
        expect(found['adds again']).toContain('redundant');
        expect(report.summary).toMatchObject({ dropped: 1, failed: 0, files: 2, redundant: 2, tests: 5 });
    });

    it('ranks the dropped copy above the kept one, both carrying their unique and runtime figures', async () => {
        let [first, second] = (await audit('--no-cache')).findings as [Finding, Finding];

        expect(first.reasons.map((reason) => reason.code)).toEqual(['redundant', 'set-cover-drop']);
        expect(first.score).toBe(45);
        expect(second.reasons.map((reason) => reason.code)).toEqual(['redundant']);
        expect(second.score).toBe(25);
        expect([first.unique, second.unique]).toEqual([0, 0]);
        expect(first.covered).toBe(second.covered);
        expect(first.file).toBe('math.spec.ts');
    });
});

describe('audit — test states', { timeout: 120_000 }, () => {
    // `fails` runs what `doubles` runs; were failures counted, `doubles` would have nothing unique
    it('counts failing and skipped tests, keeping both out of the redundancy analysis', async () => {
        let project = fixture({
            // A file whose collection yields no test at all still counts as a file
            'empty.spec.ts': 'export {};\n',
            'src/twice.ts': 'export const twice = (n: number): number => n * 2;\n',
            'states.spec.ts': [
                `import { expect, it } from 'vitest';`,
                `import { twice } from './src/twice';`,
                ``,
                `it('doubles', () => { expect(twice(2)).toBe(4); });`,
                `it('fails', () => { expect(twice(2)).toBe(5); });`,
                `it.skip('is skipped', () => { expect(twice(3)).toBe(6); });`
            ].join('\n')
        });

        try {
            let report = JSON.parse((await run(['--json', '--no-cache'], project)).output) as Report;

            expect(report.summary).toMatchObject({ failed: 1, files: 2, redundant: 0, skipped: 1, tests: 3 });
            expect(byName(report)).toEqual({ 'is skipped': ['skipped'] });
        }
        finally {
            fs.rmSync(project, { force: true, recursive: true });
        }
    });

    // Without the subprocess's own coverage the lone test would cover nothing and read as redundant
    it('skips a subprocess coverage file cut short or foreign, keeping the intact one', async () => {
        let project = fixture({
            'broken.spec.ts': [
                `import { execFileSync } from 'child_process';`,
                `import { expect, it } from 'vitest';`,
                ``,
                `import fs from 'fs';`,
                `import path from 'path';`,
                ``,
                `it('triples beside broken coverage', () => {`,
                `    let dir = process.env.NODE_V8_COVERAGE!;`,
                ``,
                `    fs.mkdirSync(dir, { recursive: true });`,
                `    fs.writeFileSync(path.join(dir, 'coverage-cut.json'), '{"result": [');`,
                `    fs.writeFileSync(path.join(dir, 'coverage-other.json'), '{}');`,
                `    expect(execFileSync(process.execPath, [path.join(import.meta.dirname, 'src/child.mjs'), '2'], { encoding: 'utf8' })).toBe('6');`,
                `});`
            ].join('\n'),
            'src/child.mjs': PROJECT['src/child.mjs']!
        });

        try {
            let report = JSON.parse((await run(['--json', '--no-cache'], project)).output) as Report;

            expect(report.summary).toMatchObject({ failed: 0, redundant: 0, tests: 1 });
        }
        finally {
            fs.rmSync(project, { force: true, recursive: true });
        }
    });

    it('skips a coverage record for a test id the reporter never saw', async () => {
        let project = fixture({
            'ghost.spec.ts': [
                `import { expect, it } from 'vitest';`,
                ``,
                `import fs from 'fs';`,
                `import path from 'path';`,
                ``,
                `it('writes a foreign record', () => {`,
                `    let file = path.join(process.env.ESPORTSPLUS_TEST_AUDIT_OUTPUT!, 'nested.jsonl');`,
                ``,
                `    fs.writeFileSync(file, JSON.stringify({ id: 'unknown', scripts: {} }) + '\\n');`,
                `    expect(fs.existsSync(file)).toBe(true);`,
                `});`
            ].join('\n')
        });

        try {
            let result = await run(['--json', '--no-cache'], project);

            expect(result.code).toBe(0);
            expect((JSON.parse(result.output) as Report).summary).toMatchObject({ failed: 0, tests: 1 });
        }
        finally {
            fs.rmSync(project, { force: true, recursive: true });
        }
    });
});

describe('audit — cache', { timeout: 120_000 }, () => {
    it('reuses unchanged files and reruns a file whose covered source changed', async () => {
        // Each run resolves the cache under the nearest node_modules; the fixture has none of its own
        fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });

        try {
            let cold = await audit(),
                warm = await audit();

            fs.appendFileSync(path.join(root, 'src/math.ts'), '\nexport const unused = 1;\n');

            let changed = await audit();

            expect([cold.summary.cached, warm.summary.cached, changed.summary.cached]).toEqual([0, 2, 1]);
            expect(byName(warm)).toEqual(byName(cold));
            expect(unweighted(changed)).toEqual(unweighted(cold));
            expect(changed.summary.dropped).toBe(cold.summary.dropped);
        }
        finally {
            fs.rmSync(path.join(root, 'node_modules'), { force: true, recursive: true });
        }
    });

    it('reruns every file once the vitest config changes', async () => {
        let config = `import { defineConfig } from 'vitest/config';\n\nexport default defineConfig({ test: {} });\n`,
            project = fixture({ ...PROJECT, 'node_modules/.keep': '', 'vitest.config.ts': config });

        try {
            let cold = JSON.parse((await run(['--json'], project)).output) as Report,
                warm = JSON.parse((await run(['--json'], project)).output) as Report;

            fs.writeFileSync(path.join(project, 'vitest.config.ts'), config.replace('{}', '{ testTimeout: 9_000 }'));

            let changed = JSON.parse((await run(['--json'], project)).output) as Report;

            expect([cold.summary.cached, warm.summary.cached, changed.summary.cached]).toEqual([0, 2, 0]);
        }
        finally {
            fs.rmSync(project, { force: true, recursive: true });
        }
    });
});

describe('audit — cli', { timeout: 120_000 }, () => {
    it('exits 1 once a test reaches the --fail-on score, and 0 below it', async () => {
        let reached = await run(['--fail-on', '45', '--no-cache'], root),
            below = await run(['--fail-on', '46', '--no-cache'], root);

        expect([reached.code, below.code]).toEqual([1, 0]);
    });

    it('prints one line per flagged test, then the summary', async () => {
        let { output } = await run(['--no-cache', '--top', '1'], root),
            lines = output.split('\n');

        expect(lines[0]).toMatch(/^\s*45\s+math\.spec\.ts:[45]\s+adds\b/);
        expect(lines[1]).toBe('… 1 more (--top to show them)');
        expect(lines).toContain('Redundant candidates (no unique coverage): 2');
        expect(lines).toContain('Tests: 5 in 2 files (0 failed, 0 skipped; 0 files from cache)');
    });

    it('reports static smells without running anything under --static', async () => {
        let report = await audit('--static');

        expect(report.summary).toMatchObject({ dynamic: false, flagged: 0, tests: 5 });
    });

    it('reports a malformed argument on stderr and exits 2', async () => {
        let err: string[] = [],
            out: string[] = [],
            code = await main(['--top', 'many'], { cwd: root, stderr: { write: (t: string) => err.push(t) }, stdout: { write: (t: string) => out.push(t) } });

        expect(code).toBe(2);
        expect(err).toEqual([`Error: @esportsplus/typescript: test-audit: --top expects a non-negative number, got 'many'\n`]);
        expect(out).toEqual([]);
    });

    it('runs the bin entry on process.argv, printing to stdout and setting the exit code', async () => {
        let argv = process.argv,
            exitCode = process.exitCode,
            written: string[] = [],
            write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => written.push(String(chunk)) > 0);

        process.argv = ['node', 'esportsplus-test-audit', '--help'];

        try {
            await import('~/audit/cli');

            expect(process.exitCode).toBe(0);
            expect(written.join('')).toMatch(/^Usage: esportsplus-test-audit /);
        }
        finally {
            process.argv = argv;
            process.exitCode = exitCode;
            write.mockRestore();
        }
    });
});
