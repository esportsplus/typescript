import { computeLineStarts } from 'typescript/ast/scanner';
import { getEntrySourceFiles } from '../adapter';

import type * as ts from '../adapter';
import type { Diagnostic } from '../kernel/types';
import type { Block, Declaration, Family } from './parse';

import discover from '../loc/discover';
import location from '../kernel/location';
import parser from './parse';
import path from 'path';
import reader from '../loc/reader';


type Checked = {
    diagnostics: Diagnostic[];
    inputs: string[];
};

// A finding inside one declaration: [offset into the file, length, message]
type Finding = [number, number, string];

type Scale = ReadonlySet<number> | undefined;


// Blocks whose declarations apply to the element of the rule around them
const CONDITIONAL = /^@(?:container|layer|media|supports)\b/i;

const FAMILIES: Readonly<Record<string, Family>> = { '.css': 'css', '.less': 'less', '.sass': 'sass', '.scss': 'scss' };

// A bare identifier, not the tail of a Sass `$var`, a Less `@var` or a longer word
const IDENTIFIER = /(?<![\w$@-])-?[a-z][a-z0-9-]*/gi;

const KEYFRAMES = /^@(?:-[a-z]+-)?keyframes\b/i;

// Animating these runs layout on every frame
const LAYOUT = new Set(['bottom', 'height', 'left', 'right', 'top', 'width']);

const OVERFLOW = /^overflow(?:-(?:block|inline|x|y))?$/;

const PREFIX = /^-[a-z]+-/;

// `&:hover`, `&.active`: the same element as the parent rule; `& .child`, `& > a` are other elements
const SAME_ELEMENT = /^&[^\s>+~,]/;

const SCROLLS = /\b(?:auto|overlay|scroll)\b/i;

const VH = /(?<![\w.-])100vh\b/gi;

const WILL_CHANGE = new Set(['auto', 'opacity', 'transform']);

const Z_INDEX = /^(-?\d+)(?:\s*!important)?$/i;


function animated(declaration: Declaration, block: Block): Finding[] {
    let property = declaration.property.replace(PREFIX, '');

    if (property === 'transition' || property === 'transition-property') {
        return layoutWords(declaration, 'transition');
    }

    if (LAYOUT.has(property) && inKeyframes(block)) {
        return [[declaration.pos, property.length, `@keyframes animates "${property}", which runs layout every frame; animate transform and opacity instead.`]];
    }

    return [];
}

// Only a rule that makes its own element scroll is known to repaint; what an element scrolls inside is not in its stylesheet
function backdrop(declaration: Declaration, block: Block): Finding[] {
    if (declaration.property.replace(PREFIX, '') !== 'backdrop-filter' || declaration.value.toLowerCase() === 'none') {
        return [];
    }

    let scrolls = false;

    for (let current: Block | undefined = block; current; current = current.parent) {
        scrolls ||= current.declarations.some(({ property, value }) => OVERFLOW.test(property) && SCROLLS.test(value));

        if (current.declarations.some(({ property, value }) => property === 'position' && /^(?:fixed|sticky)\b/i.test(value))) {
            return [];
        }

        if (!CONDITIONAL.test(current.prelude) && !SAME_ELEMENT.test(current.prelude)) {
            break;
        }
    }

    return !scrolls ? [] : [[declaration.pos, declaration.property.length, 'backdrop-filter repaints the blurred backdrop continuously on a scrolling element; use it only on position: fixed or sticky elements.']];
}

function inKeyframes(block: Block): boolean {
    for (let current: Block | undefined = block; current; current = current.parent) {
        if (KEYFRAMES.test(current.prelude)) {
            return true;
        }
    }

    return false;
}

function layoutWords(declaration: Declaration, what: string): Finding[] {
    let findings: Finding[] = [];

    for (let match of declaration.value.matchAll(IDENTIFIER)) {
        let word = match[0].toLowerCase();

        if (LAYOUT.has(word)) {
            findings.push([declaration.valuePos + match.index, word.length, `${what} animates "${word}", which runs layout every frame; animate transform and opacity instead.`]);
        }
    }

    return findings;
}

function scaleOf(options: unknown): Scale {
    let scale = typeof options === 'object' && options !== null && 'zIndex' in options && Array.isArray(options.zIndex) ? options.zIndex : undefined;

    return scale && new Set(scale.filter((entry) => typeof entry === 'number'));
}

function viewport(declaration: Declaration): Finding[] {
    return [...declaration.value.matchAll(VH)].map((match): Finding => [
        declaration.valuePos + match.index,
        match[0].length,
        '100vh does not track the mobile browser\'s collapsing toolbars (iOS Safari); use 100dvh.',
    ]);
}

function visit(block: Block, scale: Scale, out: Finding[]): void {
    for (let i = 0, n = block.declarations.length; i < n; i++) {
        let declaration = block.declarations[i]!;

        out.push(
            ...animated(declaration, block),
            ...willChange(declaration),
            ...backdrop(declaration, block),
            ...viewport(declaration),
            ...zIndex(declaration, scale),
        );
    }

    for (let i = 0, n = block.children.length; i < n; i++) {
        visit(block.children[i]!, scale, out);
    }
}

function willChange(declaration: Declaration): Finding[] {
    if (declaration.property !== 'will-change') {
        return [];
    }

    let findings: Finding[] = [];

    for (let match of declaration.value.matchAll(IDENTIFIER)) {
        if (!WILL_CHANGE.has(match[0].toLowerCase()) && match[0].toLowerCase() !== 'important') {
            findings.push([declaration.valuePos + match.index, match[0].length, `will-change: ${match[0]} promotes a layer for a property the compositor cannot animate alone; use will-change only for transform or opacity.`]);
        }
    }

    return findings;
}

// Only literal integers are checked: a variable or custom property is how a layer scale is named
function zIndex(declaration: Declaration, scale: Scale): Finding[] {
    let literal = scale && declaration.property === 'z-index' ? Z_INDEX.exec(declaration.value) : null;

    if (!literal || scale!.has(Number(literal[1]))) {
        return [];
    }

    return [[declaration.valuePos, literal[1]!.length, `z-index ${literal[1]} is not on the configured scale (${[...scale!].join(', ')}); use a layer from it.`]];
}


// CSS performance rules over the stylesheets the project imports (followed through `@import`/`@use`/`@forward`)
const check = (program: ts.Program, options: unknown): Checked => {
    let diagnostics: Diagnostic[] = [],
        read = reader(),
        scale = scaleOf(options),
        { assets, reads } = discover(program, getEntrySourceFiles(program), read);

    for (let i = 0, n = assets.length; i < n; i++) {
        let file = assets[i]!,
            family = FAMILIES[path.extname(file).toLowerCase()],
            text = family === undefined ? undefined : read(file);

        if (text === undefined) {
            continue;
        }

        let findings: Finding[] = [],
            starts = computeLineStarts(text);

        visit(parser.parse(text, family!), scale, findings);

        for (let [pos, length, message] of findings.sort((a, b) => a[0] - b[0])) {
            diagnostics.push({ channel: 'styles', location: location.at(file, starts, pos, pos + length), message, related: [] });
        }
    }

    return { diagnostics, inputs: reads };
};


export default { check };
