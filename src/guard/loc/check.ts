import { getEntrySourceFiles } from '../adapter';

import type * as ts from '../adapter';
import type { Diagnostic } from '../kernel/types';
import type { Limits } from './files';

import discover from './discover';
import files from './files';
import fs from 'fs';


type Checked = {
    diagnostics: Diagnostic[];
    inputs: string[];
};

type Options = Partial<Limits> & {
    files?: unknown;
};


// Physical lines, as the editor numbers them; a trailing newline does not open another line
function count(text: string): number {
    if (text === '') {
        return 0;
    }

    let lines = 1;

    for (let i = 0, n = text.length; i < n; i++) {
        if (text.charCodeAt(i) === 10) {
            lines++;
        }
    }

    return text.charCodeAt(text.length - 1) === 10 ? lines - 1 : lines;
}

// The file's LOC finding, if any, then one finding per line wider than `width`
function diagnose(fileName: string, text: string, limits: Limits, width: number, pattern?: string): Diagnostic[] {
    let diagnostics = wide(fileName, text, width, pattern),
        lines = count(text);

    if (lines < limits.warn) {
        return diagnostics;
    }

    let end = text.indexOf('\n'),
        hard = lines >= limits.error;

    diagnostics.unshift({
        channel: 'loc',
        location: { column: 1, end: end === -1 ? text.length : end, fileName, line: 1, pos: 0 },
        message: message(lines, hard, limits, pattern),
        related: [],
        severity: hard ? 'error' : 'warn',
    });

    return diagnostics;
}

// A `loc.files` pattern without a target names warn as the target instead
function message(lines: number, hard: boolean, { error, target, warn }: Limits, pattern?: string): string {
    let scope = pattern === undefined ? '' : ` for "${pattern}"`;

    if (hard) {
        return `file has ${lines} LOC; ${error} LOC is the hard limit${scope} and fails the build. `
            + (target === undefined ? `Under ${warn} LOC per file is the target` : `${target} LOC or less per file is the target`)
            + ', split this file.';
    }

    return target === undefined
        ? `file has ${lines} LOC; ${warn} LOC is a soft limit${scope} and we recommend refactoring.`
        : `file has ${lines} LOC; ${target} LOC or less per file is the target, ${warn} LOC is a soft limit${scope} and we recommend refactoring.`;
}

// Characters (code points) between `start` and `end`; a line within `width` code units needs no count
function measure(text: string, start: number, end: number, width: number): number {
    if (end - start <= width) {
        return end - start;
    }

    let characters = 0;

    for (let i = start; i < end; i++) {
        let code = text.charCodeAt(i);

        // A high surrogate and the low one after it are one character
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < end) {
            i++;
        }

        characters++;
    }

    return characters;
}

function wide(fileName: string, text: string, width: number, pattern?: string): Diagnostic[] {
    let diagnostics: Diagnostic[] = [],
        line = 0,
        scope = pattern === undefined ? '' : ` for "${pattern}"`,
        start = 0;

    for (let i = 0, n = text.length; i <= n; i++) {
        if (i < n && text.charCodeAt(i) !== 10) {
            continue;
        }

        let end = i > start && text.charCodeAt(i - 1) === 13 ? i - 1 : i,
            characters = measure(text, start, end, width);

        if (characters > width) {
            diagnostics.push({
                channel: 'loc',
                location: { column: 1, end, fileName, line: line + 1, pos: start },
                message: `line is ${characters} characters wide; ${width} is the max${scope}. Wrap or shorten it.`,
                related: [],
                severity: 'error',
            });
        }

        line++;
        start = i + 1;
    }

    return diagnostics;
}

// TS/JS files use the top-level limits unless a configured pattern matches them; any other file the
// project imports is checked only when one does
function check(program: ts.Program, options: unknown, projectRoot: string): Checked {
    let {
            error = files.DEFAULTS.error,
            files: patterns,
            target = files.DEFAULTS.target,
            warn = files.DEFAULTS.warn,
            width = files.DEFAULTS.width,
        } = options as Options,
        base: Limits = { error, target, warn },
        diagnostics: Diagnostic[] = [],
        rules = files.compile(patterns),
        sources = getEntrySourceFiles(program);

    for (let i = 0, n = sources.length; i < n; i++) {
        let sf = sources[i]!,
            rule = files.match(rules, sf.fileName, projectRoot),
            found = rule
                ? diagnose(sf.fileName, sf.text, rule, rule.width ?? width, rule.pattern)
                : diagnose(sf.fileName, sf.text, base, width);

        diagnostics.push(...found);
    }

    if (rules.length === 0) {
        return { diagnostics, inputs: [] };
    }

    let texts = new Map<string, string | undefined>();

    let read = (file: string): string | undefined => {
        if (!texts.has(file)) {
            let text: string | undefined;

            try {
                text = fs.readFileSync(file, 'utf8');
            }
            catch {
                text = undefined;
            }

            texts.set(file, text);
        }

        return texts.get(file);
    };

    let { assets, reads } = discover(program, sources, read);

    for (let i = 0, n = assets.length; i < n; i++) {
        let file = assets[i]!,
            rule = files.match(rules, file, projectRoot);

        if (!rule) {
            continue;
        }

        let text = read(file);

        if (text !== undefined) {
            diagnostics.push(...diagnose(file, text, rule, rule.width ?? width, rule.pattern));
        }
    }

    return { diagnostics, inputs: reads };
}


export default { check, count };
