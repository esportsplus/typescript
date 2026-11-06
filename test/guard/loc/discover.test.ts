import { describe, expect, it } from 'vitest';

import { analyzeFixture } from '../harness';


const FILES = {
    '*.glsl': { error: 6, warn: 4 },
    '*.scss': { error: 6, warn: 4 }
};


function big(line = 'a {}'): string {
    return (line + '\n').repeat(10);
}

function flagged(sources: Record<string, string>, compilerOptions?: Record<string, unknown>): string[] {
    return analyzeFixture(sources, { channels: { loc: { files: FILES } }, compilerOptions })
        .map((diagnostic) => diagnostic.location.fileName.replace(/^.*\/src\//, ''))
        .sort();
}


describe('loc — discovery from modules', () => {
    it('follows a default import', () => {
        expect(flagged({ 'a.scss': big(), 'a.ts': `import s from './a.scss';\nexport { s };\n` })).toEqual(['a.scss']);
    });

    it('follows a side-effect import', () => {
        expect(flagged({ 'a.scss': big(), 'a.ts': `import './a.scss';\n` })).toEqual(['a.scss']);
    });

    it('follows `export … from`', () => {
        expect(flagged({ 'a.glsl': big('x;'), 'a.ts': `export { default } from './a.glsl';\n` })).toEqual(['a.glsl']);
    });

    it('follows `import()` with a literal argument', () => {
        expect(flagged({ 'a.scss': big(), 'a.ts': `export let load = () => import('./a.scss');\n` })).toEqual(['a.scss']);
    });

    it('follows `new URL(…, import.meta.url)`', () => {
        expect(flagged({ 'a.glsl': big('x;'), 'a.ts': `export let url = new URL('./a.glsl', import.meta.url);\n` })).toEqual(['a.glsl']);
    });

    it('ignores `new URL` without `import.meta.url`', () => {
        expect(flagged({ 'a.glsl': big('x;'), 'a.ts': `export let url = new URL('./a.glsl', 'https://example.com/');\n` })).toEqual([]);
    });

    it('strips Vite query suffixes', () => {
        expect(flagged({
            'a.glsl': big('x;'),
            'a.ts': [
                `import a from './a.glsl?raw';`,
                `import b from './b.scss?inline';`,
                `import c from './c.glsl?url';`,
                `import d from './d.glsl?worker&inline';`,
                `export { a, b, c, d };`
            ].join('\n'),
            'b.scss': big(),
            'c.glsl': big('x;'),
            'd.glsl': big('x;')
        })).toEqual(['a.glsl', 'b.scss', 'c.glsl', 'd.glsl']);
    });

    it('resolves relative specifiers against the importing file', () => {
        expect(flagged({
            'styles/a.scss': big(),
            'ui/deep/a.ts': `import '../../styles/a.scss';\n`
        })).toEqual(['styles/a.scss']);
    });

    it('resolves tsconfig `paths` aliases', () => {
        expect(flagged(
            { 'a.ts': `import '~/styles/a.scss';\n`, 'styles/a.scss': big() },
            { paths: { '~/*': ['./src/*'] } }
        )).toEqual(['styles/a.scss']);
    });

    it('skips bare package specifiers', () => {
        expect(flagged({ '../node_modules/pkg/a.scss': big(), 'a.ts': `import 'pkg/a.scss';\n` })).toEqual([]);
    });

    it('skips a specifier that names no file', () => {
        expect(flagged({ 'a.ts': `import './missing.scss';\n` })).toEqual([]);
    });

    it('ignores files nothing imports', () => {
        expect(flagged({ 'a.ts': `export let a = 1;\n`, 'orphan.glsl': big('x;'), 'orphan.scss': big() })).toEqual([]);
    });
});

describe('loc — discovery through stylesheets and shaders', () => {
    it('resolves Sass partials and `index` files', () => {
        expect(flagged({
            '_vars.scss': big(),
            'a.scss': `@use 'vars';\n@use 'theme' as t;\n`,
            'a.ts': `import './a.scss';\n`,
            'theme/_index.scss': big()
        })).toEqual(['_vars.scss', 'theme/_index.scss']);
    });

    it('follows `@use`, `@forward` and `@import` transitively', () => {
        expect(flagged({
            'a.scss': `@use './b' with ($x: 'not-a-file');\n`,
            'a.ts': `import './a.scss';\n`,
            'b.scss': `@forward "c";\n`,
            'c.scss': `@import 'd', url("e.scss");\n`,
            'd.scss': big(),
            'e.scss': big()
        })).toEqual(['d.scss', 'e.scss']);
    });

    it('does not follow commented-out rules or built-in modules', () => {
        expect(flagged({
            'a.scss': `@use 'sass:math';\n// @use 'b';\n/* @use 'c'; */\n`,
            'a.ts': `import './a.scss';\n`,
            'b.scss': big(),
            'c.scss': big()
        })).toEqual([]);
    });

    it('follows GLSL `#include`', () => {
        expect(flagged({
            'a.ts': `import shader from './main.glsl?raw';\nexport { shader };\n`,
            'lib/noise.glsl': big('x;'),
            'main.glsl': `#include "lib/noise.glsl"\n// #include "skipped.glsl"\nvoid main() {}\n`,
            'skipped.glsl': big('x;')
        })).toEqual(['lib/noise.glsl']);
    });

    it('terminates on cycles and reports each file once', () => {
        expect(flagged({
            'a.scss': `@use 'b';\n` + big(),
            'a.ts': `import './a.scss';\nimport './b.scss';\n`,
            'b.scss': `@use 'a';\n` + big()
        })).toEqual(['a.scss', 'b.scss']);
    });

    it('follows unconfigured stylesheets to configured ones', () => {
        expect(flagged({
            'a.css': `@import './b.scss';\n` + big(),
            'a.ts': `import './a.css';\n`,
            'b.scss': big()
        })).toEqual(['b.scss']);
    });
});
