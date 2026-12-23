import { describe, expect, it } from 'vitest';

import { analyzeFixture } from '../harness';
import { configFromObject } from '~/guard/kernel/config';

import parser from '~/guard/styles/parse';

import type { Block } from '~/guard/styles/parse';


function flagged(sheets: Record<string, string>, options: Record<string, unknown> = {}): string[] {
    let names = Object.keys(sheets),
        sources: Record<string, string> = { 'a.ts': names.map((name) => `import './${name}';\n`).join('') };

    return analyzeFixture({ ...sources, ...sheets }, { channels: { styles: options } })
        .map(({ location, message }) => `${location.fileName.replace(/^.*\/src\//, '')}:${location.line}:${location.column} ${message.slice(0, message.indexOf(';'))}`);
}

function shape(block: Block): unknown {
    return {
        children: block.children.map(shape),
        declarations: block.declarations.map(({ property, value }) => `${property}=${value}`),
        prelude: block.prelude
    };
}


describe('styles — parser', () => {
    it('reads nested brace blocks, declarations and their offsets', () => {
        let text = 'a { color: red; b { top: 0 } }\n',
            root = parser.parse(text, 'scss'),
            [declaration] = root.children[0]!.declarations;

        expect(shape(root)).toEqual({
            children: [{ children: [{ children: [], declarations: ['top=0'], prelude: 'b' }], declarations: ['color=red'], prelude: 'a' }],
            declarations: [],
            prelude: ''
        });
        expect(text.slice(declaration!.pos, declaration!.end)).toBe('color: red');
        expect(text.slice(declaration!.valuePos)).toMatch(/^red;/);
    });

    it('blanks comments, strings and url() bodies', () => {
        let root = parser.parse('/* a { top: 0 } */\nb { content: "}; x: y"; background: url(http://x/{y}); }\n// c { z: 1 }\n', 'scss');

        expect(shape(root)).toEqual({
            children: [{ children: [], declarations: ['content="__ __ _"', 'background=url(____________)'], prelude: 'b' }],
            declarations: [],
            prelude: ''
        });
    });

    it('keeps `//` as code in plain CSS, and ends an unterminated string or comment', () => {
        expect(parser.parse('a { b: c }\n', 'css').children).toHaveLength(1);
        expect(parser.parse('a { content: "x\n; top: 0 }', 'css').children[0]!.declarations.map(({ property }) => property)).toEqual(['content', 'top']);
        expect(parser.parse('a { top: 0 } /* b { left: 0 }', 'css').children).toHaveLength(1);
        expect(parser.parse('} a { top: 0 }', 'css').children).toHaveLength(1);
        expect(parser.parse('a { content: "x\\"}"; top: 0 }', 'css').children[0]!.declarations.map(({ property }) => property)).toEqual(['content', 'top']);
        expect(parser.parse('a { content: "x', 'css').children[0]!.declarations.map(({ value }) => value)).toEqual(['"_']);
        expect(parser.parse('a { b: url(x', 'css').children[0]!.declarations.map(({ value }) => value)).toEqual(['url(_']);
    });

    it('skips interpolation, parentheses, variables, at-rules, mixins and non-properties', () => {
        let root = parser.parse('$x: 1;\n@include m;\n.#{$a} { @b: 2; width: calc(1px; 2px); +m; --c: 1; d; e:f }\n.m(@a; @b) { top: @{x} }\n', 'scss');

        expect(root.declarations).toEqual([]);
        expect(shape(root.children[0]!)).toEqual({ children: [], declarations: ['width=calc(1px; 2px)', 'e=f'], prelude: '.#{$a}' });
        expect(root.children[1]!.declarations.map(({ property }) => property)).toEqual(['top']);
    });

    it('reads the indented syntax by indentation', () => {
        let root = parser.parse('a\n  color: red\n  b\n    top: 0\n\n  left: 1\nc: d\n', 'sass');

        expect(shape(root)).toEqual({
            children: [{ children: [{ children: [], declarations: ['top=0'], prelude: 'b' }], declarations: ['color=red', 'left=1'], prelude: 'a' }],
            declarations: ['c=d'],
            prelude: ''
        });
    });

    it('takes the lines indented under a Sass comment that opens its line', () => {
        let text = '// note\n  top: 0\na\n  /* x */\n    left: 0\n  b: c // trailing\n    d: e\n/* open\n  width: 0\nf: g\n',
            root = parser.parse(text, 'sass');

        expect(shape(root)).toEqual({
            children: [{ children: [{ children: [], declarations: ['d=e'], prelude: 'b: c' }], declarations: [], prelude: 'a' }],
            declarations: ['f=g'],
            prelude: ''
        });
    });

    it('runs a Sass comment to the end of the file', () => {
        expect(parser.parse('a\n  top: 0\n// x\n  y', 'sass').children[0]!.declarations).toHaveLength(1);
        expect(parser.parse('/* x', 'sass').declarations).toEqual([]);
    });
});

describe('styles — rules', () => {
    it('flags transitions and keyframes of layout properties', () => {
        expect(flagged({
            'a.scss': 'a { transition: width 1s, transform 1s, $height 1s; -webkit-transition-property: top, opacity; }\n'
                + '@keyframes k { from { left: 0; opacity: 0 } to { left: 10px } }\n'
                + 'b { top: 0; }\n'
        })).toEqual([
            'a.scss:1:17 transition animates "width", which runs layout every frame',
            'a.scss:1:82 transition animates "top", which runs layout every frame',
            'a.scss:2:23 @keyframes animates "left", which runs layout every frame',
            'a.scss:2:50 @keyframes animates "left", which runs layout every frame'
        ]);
    });

    it('allows will-change only for transform and opacity', () => {
        expect(flagged({ 'a.css': 'a { will-change: transform, top !important; } b { will-change: auto; } c { color: red }\n' })).toEqual([
            'a.css:1:29 will-change: top promotes a layer for a property the compositor cannot animate alone'
        ]);
    });

    it('flags backdrop-filter only on an element its own rule makes scroll, unless fixed or sticky', () => {
        expect(flagged({
            'a.scss': 'a { backdrop-filter: blur(4px); overflow: auto; }\n'
                + 'b { overflow: scroll; position: fixed; -webkit-backdrop-filter: blur(4px); }\n'
                + 'c { overflow: auto; position: sticky; &:hover { backdrop-filter: blur(1px); } }\n'
                + 'd { overflow-y: scroll; &.e { backdrop-filter: blur(1px); } & .f { backdrop-filter: blur(1px); } }\n'
                + 'g { backdrop-filter: none; overflow: auto; }\n'
                + '.--glass { backdrop-filter: blur(4px); overflow: hidden; }\n'
        })).toEqual([
            'a.scss:1:5 backdrop-filter repaints the blurred backdrop continuously on a scrolling element',
            'a.scss:4:31 backdrop-filter repaints the blurred backdrop continuously on a scrolling element'
        ]);
    });

    it('suggests 100dvh for 100vh', () => {
        expect(flagged({ 'a.less': 'a { height: 100vh; min-height: calc(100vh - 1px); max-height: 100dvh; b: 1100vh; }\n' })).toEqual([
            'a.less:1:13 100vh does not track the mobile browser\'s collapsing toolbars (iOS Safari)',
            'a.less:1:37 100vh does not track the mobile browser\'s collapsing toolbars (iOS Safari)'
        ]);
    });

    it('checks literal z-index values against the configured scale', () => {
        let sheet = { 'a.sass': 'a\n  z-index: 10\nb\n  z-index: 7 !important\nc\n  z-index: $z-modal\nd\n  z-index: auto\n' };

        expect(flagged(sheet)).toEqual([]);
        expect(flagged(sheet, { zIndex: [0, 10, 20] })).toEqual(['a.sass:4:12 z-index 7 is not on the configured scale (0, 10, 20)']);
    });

    it('checks only the stylesheets the project imports, through @use', () => {
        expect(flagged({ 'a.scss': '@use "b";\n', 'b.scss': 'a { height: 100vh }\n', 'c.glsl': 'x' })).toEqual([
            'b.scss:1:13 100vh does not track the mobile browser\'s collapsing toolbars (iOS Safari)'
        ]);
    });

    it('validates zIndex', () => {
        expect(() => configFromObject({ styles: { zIndex: [] } }, '/x')).toThrow('styles.zIndex must be a non-empty array of integers');
        expect(() => configFromObject({ styles: { zIndex: [1.5] } }, '/x')).toThrow('styles.zIndex must be a non-empty array of integers');
    });
});
