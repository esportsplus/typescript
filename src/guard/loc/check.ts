import { getEntrySourceFiles } from '../adapter';

import type * as ts from '../adapter';
import type { Diagnostic } from '../kernel/types';
import type { Rule } from './files';

import discover from './discover';
import files from './files';
import fs from 'fs';


type Checked = {
    diagnostics: Diagnostic[];
    inputs: string[];
};


const HARD = 1000;

const SOFT = 800;

const TARGET = 500;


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

function diagnose(fileName: string, text: string, rule: Rule | undefined): Diagnostic | undefined {
    let lines = count(text),
        soft = rule?.warn ?? SOFT;

    if (lines < soft) {
        return undefined;
    }

    let end = text.indexOf('\n'),
        error = rule?.error ?? HARD,
        hard = lines >= error,
        message: string;

    if (rule) {
        message = hard
            ? `file has ${lines} LOC; ${error} LOC is the hard limit for "${rule.pattern}" and fails the build. Under ${rule.warn} LOC per file is the target, split this file.`
            : `file has ${lines} LOC; ${rule.warn} LOC is a soft limit for "${rule.pattern}" and we recommend refactoring.`;
    }
    else {
        message = hard
            ? `file has ${lines} LOC; ${HARD} LOC is the hard limit and fails the build. ${TARGET} LOC or less per file is the target, split this file.`
            : `file has ${lines} LOC; ${TARGET} LOC or less per file is the target, ${SOFT} LOC is a soft limit and we recommend refactoring.`;
    }

    return {
        channel: 'loc',
        location: { column: 1, end: end === -1 ? text.length : end, fileName, line: 1, pos: 0 },
        message,
        related: [],
        severity: hard ? 'error' : 'warn',
    };
}

// TS/JS files keep the 800/1000 defaults unless a configured pattern matches them; any other file the
// project imports is checked only when one does
function check(program: ts.Program, options: unknown, projectRoot: string): Checked {
    let diagnostics: Diagnostic[] = [],
        rules = files.compile((options as { files?: unknown } | undefined)?.files),
        sources = getEntrySourceFiles(program);

    for (let i = 0, n = sources.length; i < n; i++) {
        let sf = sources[i]!,
            diagnostic = diagnose(sf.fileName, sf.text, files.match(rules, sf.fileName, projectRoot));

        if (diagnostic) {
            diagnostics.push(diagnostic);
        }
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

        let text = read(file),
            diagnostic = text === undefined ? undefined : diagnose(file, text, rule);

        if (diagnostic) {
            diagnostics.push(diagnostic);
        }
    }

    return { diagnostics, inputs: reads };
}


export default { check, count };
