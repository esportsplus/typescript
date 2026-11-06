import { getEntrySourceFiles } from '../adapter';

import type * as ts from '../adapter';
import type { Diagnostic } from '../kernel/types';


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

function diagnose(sf: ts.SourceFile): Diagnostic | undefined {
    let lines = count(sf.text);

    if (lines < SOFT) {
        return undefined;
    }

    let end = sf.text.indexOf('\n'),
        hard = lines >= HARD;

    return {
        channel: 'loc',
        location: { column: 1, end: end === -1 ? sf.text.length : end, fileName: sf.fileName, line: 1, pos: 0 },
        message: hard
            ? `file has ${lines} LOC; ${HARD} LOC is the hard limit and fails the build. ${TARGET} LOC or less per file is the target, split this file.`
            : `file has ${lines} LOC; ${TARGET} LOC or less per file is the target, ${SOFT} LOC is a soft limit and we recommend refactoring.`,
        related: [],
        severity: hard ? 'error' : 'warn',
    };
}

function check(program: ts.Program): Diagnostic[] {
    let diagnostics: Diagnostic[] = [],
        files = getEntrySourceFiles(program);

    for (let i = 0, n = files.length; i < n; i++) {
        let diagnostic = diagnose(files[i]!);

        if (diagnostic) {
            diagnostics.push(diagnostic);
        }
    }

    return diagnostics;
}


export default { check, count };
