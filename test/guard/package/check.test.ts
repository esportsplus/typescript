import { afterEach, describe, expect, it } from 'vitest';

import fs from 'node:fs';
import path from 'node:path';

import { analyzeFixture } from '../harness';
import { configFromObject } from '~/guard/kernel/config';
import { createFixtureDir } from '../../cli/fixtures';

import packages from '~/guard/package/check';


let dirs: string[] = [];


function run(manifest: unknown, options: unknown = {}): { line: number; message: string }[] {
    let dir = createFixtureDir('.fixture-package-');

    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'package.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest, null, 4));

    return packages.check(dir, options).diagnostics.map(({ location, message }) => ({ line: location.line, message }));
}

function valid(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        dependencies: { a: '1' },
        exports: { '.': { default: './build/index.js', types: './build/index.d.ts' } },
        main: 'build/index.js',
        scripts: { build: 'tsc', prepare: 'pnpm build' },
        type: 'module',
        ...overrides
    };
}


afterEach(() => {
    for (let dir of dirs.splice(0)) {
        fs.rmSync(dir, { force: true, recursive: true });
    }
});


describe('package — manifest', () => {
    it('reports nothing for a compliant package.json', () => {
        expect(run(valid())).toEqual([]);
    });

    it('reports nothing, reading only the path, without a package.json', () => {
        let dir = createFixtureDir('.fixture-package-');

        dirs.push(dir);
        expect(packages.check(dir, {})).toEqual({ diagnostics: [], inputs: [`${dir.replace(/\\/g, '/')}/package.json`] });
    });

    it('reports a package.json that is not JSON, at its start', () => {
        let [finding] = run('{ "type": ');

        expect(finding!.line).toBe(1);
        expect(finding!.message).toMatch(/^package\.json is not valid JSON \(SyntaxError: /);
    });

    it('reports a package.json that is not an object', () => {
        expect(run('[]')).toEqual([{ line: 1, message: 'package.json must be a JSON object' }]);
        expect(run('"module"')).toEqual([{ line: 1, message: 'package.json must be a JSON object' }]);
    });

    it('reads a byte-order mark and every JSON value kind', () => {
        expect(run(String.fromCharCode(0xFEFF) + JSON.stringify({ ...valid(), extra: [1, true, null, 'q"uote', { k: [] }], files: [] }))).toEqual([]);
    });
});

describe('package — type and main', () => {
    it('requires "type": "module", at the key', () => {
        expect(run(valid({ type: 'commonjs' }))).toEqual([{ line: 16, message: '"type" must be "module"; packages are ESM only.' }]);
    });

    it('anchors a missing "type" at the document start', () => {
        let { type: _, ...rest } = valid();

        expect(run(rest)).toEqual([{ line: 1, message: '"type" must be "module"; packages are ESM only.' }]);
    });

    it('rejects a CommonJS main', () => {
        expect(run(valid({ main: 'build/index.cjs' }))).toEqual([
            { line: 11, message: '"main" points at CommonJS ("build/index.cjs"); packages are ESM only, point it at the built .js entry.' }
        ]);
    });
});

describe('package — scripts', () => {
    it('requires prepare to run the build when there is one', () => {
        let message = '"scripts.prepare" must run the build ("pnpm build").';

        expect(run(valid({ scripts: { build: 'tsc' } }))).toEqual([{ line: 12, message }]);
        expect(run(valid({ scripts: { build: 'tsc', prepare: 'husky' } }))).toEqual([{ line: 14, message }]);
        expect(run(valid({ scripts: { build: 'tsc', prepare: 'pnpm compile' } }))).toEqual([{ line: 14, message }]);
    });

    it('accepts prepare running build in any segment', () => {
        expect(run(valid({ scripts: { build: 'tsc', prepare: 'husky && npm run build' } }))).toEqual([]);
        expect(run(valid({ scripts: { build: 'tsc', prepare: 'pnpm build && node scripts/hooks.js' } }))).toEqual([]);
        expect(run(valid({ scripts: { build: 'tsc', prepare: 'yarn build; echo done' } }))).toEqual([]);
    });

    it('does not ask for prepublishOnly', () => {
        expect(run(valid({ scripts: { build: 'tsc', prepare: 'pnpm build' } }))).toEqual([]);
    });

    it('has nothing to ask of a package without a build', () => {
        expect(run(valid({ scripts: { test: 'vitest' } }))).toEqual([]);
        expect(run(valid({ scripts: undefined }))).toEqual([]);
    });
});

describe('package — exports', () => {
    it('requires types and default (or import) on each object entry', () => {
        let found = run(valid({
            exports: {
                '.': { import: './build/index.js', types: './build/index.d.ts' },
                './a': { default: './build/a.js' },
                './b': { types: './build/b.d.ts' },
                './c': { node: './build/c.js' },
                './package.json': './package.json'
            }
        }));

        expect(found.map(({ message }) => message)).toEqual([
            'export "./a" has no "types" condition; each entry names its types and its runtime file.',
            'export "./b" has no "default" (or "import") condition; each entry names its types and its runtime file.',
            'export "./c" has no "types" or "default" (or "import") condition; each entry names its types and its runtime file.'
        ]);
    });

    it('checks a conditions object as the single entry', () => {
        expect(run(valid({ exports: { default: './build/index.js' } })).map(({ message }) => message)).toEqual([
            'export "." has no "types" condition; each entry names its types and its runtime file.'
        ]);
    });

    it('ignores a string exports', () => {
        expect(run(valid({ exports: './build/index.js' }))).toEqual([]);
    });
});

describe('package — dependencies', () => {
    it('allows one runtime dependency by default', () => {
        expect(run(valid({ dependencies: { a: '1', b: '1' } }))).toEqual([{
            line: 2,
            message: '2 runtime dependencies (a, b); at most 1 allowed. Prefer platform APIs, and move build and test tooling to devDependencies.'
        }]);
        expect(run(valid({ dependencies: undefined }))).toEqual([]);
    });

    it('reads maxDependencies', () => {
        expect(run(valid({ dependencies: { a: '1', b: '1' } }), { maxDependencies: 2 })).toEqual([]);
        expect(run(valid(), { maxDependencies: 0 })).toHaveLength(1);
    });
});

describe('package — channel', () => {
    it('runs through analyze at the package.json location', () => {
        let found = analyzeFixture({ 'a.ts': 'export {};\n' }, {
            channels: { package: {} },
            files: { 'package.json': JSON.stringify(valid({ type: 'commonjs' }), null, 4) }
        });

        expect(found.map(({ channel, location }) => [channel, location.fileName.endsWith('/package.json'), location.line, location.column])).toEqual([
            ['package', true, 16, 5]
        ]);
    });

    it('validates maxDependencies', () => {
        expect(() => configFromObject({ package: { maxDependencies: -1 } }, '/x')).toThrow('package.maxDependencies must be a non-negative integer');
    });
});
