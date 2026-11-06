import { computeLineStarts, createScanner, skipTrivia } from 'typescript/ast/scanner';
import { getEntrySourceFiles, SyntaxKind } from '../adapter';

import type * as ts from '../adapter';
import type { Diagnostic } from '../kernel/types';


type Comment = {
    end: number;
    first: number;
    jsdoc: boolean;
    kind: SyntaxKind;
    last: number;
    pos: number;
    trailing: boolean;
};

type Group = {
    end: number;
    first: number;
    last: number;
    lines: number;
    pos: number;
};

type Options = {
    jsdoc: boolean;
    max: number;
};


const LITERALS = new Set<SyntaxKind>([
    SyntaxKind.JsxText,
    SyntaxKind.JsxTextAllWhiteSpaces,
    SyntaxKind.NoSubstitutionTemplateLiteral,
    SyntaxKind.RegularExpressionLiteral,
    SyntaxKind.StringLiteral,
    SyntaxKind.TemplateHead,
    SyntaxKind.TemplateMiddle,
    SyntaxKind.TemplateTail,
]);

const PRAGMA = /^(?:\/\/\/\s*<|(?:\/\/|\/\*)\s*(?:@ts-|(?:es|ox)lint-(?:disable|enable)))/;


function check(program: ts.Program, raw: unknown): Diagnostic[] {
    let diagnostics: Diagnostic[] = [],
        files = getEntrySourceFiles(program),
        options = parse(raw);

    for (let i = 0, n = files.length; i < n; i++) {
        let sf = files[i]!,
            starts = computeLineStarts(sf.text),
            groups = group(scan(sf, starts), options);

        for (let j = 0, m = groups.length; j < m; j++) {
            let { end, first, lines, pos } = groups[j]!;

            if (lines <= options.max) {
                continue;
            }

            diagnostics.push({
                channel: 'comments',
                location: { column: pos - starts[first]! + 1, end, fileName: sf.fileName, line: first + 1, pos },
                message: `comment spans ${lines} lines; the max is ${options.max}. Cut the comment or move the rationale to the commit message.`,
                related: [],
            });
        }
    }

    return diagnostics;
}

function group(comments: Comment[], options: Options): Group[] {
    let groups: Group[] = [],
        open: Group | undefined;

    for (let i = 0, n = comments.length; i < n; i++) {
        let comment = comments[i]!;

        if (options.jsdoc && comment.jsdoc) {
            open = undefined;
            continue;
        }

        let joinable = comment.kind === SyntaxKind.SingleLineCommentTrivia && !comment.trailing;

        if (joinable && open && open.last + 1 === comment.first) {
            open.end = comment.end;
            open.last = comment.first;
            open.lines++;
            continue;
        }

        let next = { end: comment.end, first: comment.first, last: comment.last, lines: comment.last - comment.first + 1, pos: comment.pos };

        groups.push(next);
        open = joinable ? next : undefined;
    }

    return groups;
}

function lineOf(starts: number[], pos: number): number {
    let high = starts.length - 1,
        low = 0;

    while (low < high) {
        let mid = (low + high + 1) >> 1;

        if (starts[mid]! <= pos) {
            low = mid;
        }
        else {
            high = mid - 1;
        }
    }

    return low;
}

// Start -> end of every literal token, so the scanner skips what it cannot disambiguate alone (regex, template, JSX text)
function literals(sf: ts.SourceFile): Map<number, number> {
    let out = new Map<number, number>(),
        text = sf.text;

    let visit = (node: ts.Node): void => {
        if (!LITERALS.has(node.kind)) {
            node.forEachChild(visit);
            return;
        }

        let start = node.kind === SyntaxKind.JsxText || node.kind === SyntaxKind.JsxTextAllWhiteSpaces
            ? node.pos
            : skipTrivia(text, node.pos);

        if (start < node.end) {
            out.set(start, node.end);
        }
    };

    sf.forEachChild(visit);

    return out;
}

function parse(raw: unknown): Options {
    let { exclude, max } = raw as { exclude?: ReadonlyArray<string>; max?: number };

    return {
        jsdoc: exclude?.includes('jsdoc') ?? false,
        max: max ?? 1,
    };
}

function scan(sf: ts.SourceFile, starts: number[]): Comment[] {
    let comments: Comment[] = [],
        skip = literals(sf),
        text = sf.text,
        scanner = createScanner(false, undefined, text);

    for (let kind = scanner.scan(); kind !== SyntaxKind.EndOfFile; kind = scanner.scan()) {
        let pos = scanner.getTokenStart(),
            end = skip.get(pos);

        if (end !== undefined) {
            scanner.resetTokenState(end);
            continue;
        }

        if (kind !== SyntaxKind.SingleLineCommentTrivia && kind !== SyntaxKind.MultiLineCommentTrivia) {
            continue;
        }

        end = scanner.getTokenEnd();

        if (PRAGMA.test(text.slice(pos, Math.min(end, pos + 64)))) {
            continue;
        }

        let first = lineOf(starts, pos);

        comments.push({
            end,
            first,
            jsdoc: kind === SyntaxKind.MultiLineCommentTrivia && text.charCodeAt(pos + 2) === 42 && end - pos > 4,
            kind,
            last: lineOf(starts, end - 1),
            pos,
            trailing: text.slice(starts[first], pos).trim() !== '',
        });
    }

    return comments;
}


export default { check, scan };
