import { computeLineStarts, createScanner, skipTrivia } from 'typescript/ast/scanner';
import { getEntrySourceFiles, SyntaxKind } from '../adapter';

import type * as ts from '../adapter';
import type { Diagnostic } from '../kernel/types';

import location from '../kernel/location';


type Comment = {
    end: number;
    first: number;
    kind: Kind;
    last: number;
    pos: number;
    trailing: boolean;
};

type Group = {
    end: number;
    first: number;
    kind: Kind;
    last: number;
    lines: number;
    pos: number;
};

type Kind = keyof Options;

type Options = {
    block: number;
    jsdoc: number;
    line: number;
};


const DEFAULTS: Readonly<Options> = { block: 3, jsdoc: 12, line: 3 };

const LABELS: Readonly<Record<Kind, string>> = { block: 'block comment', jsdoc: 'JSDoc block', line: 'line comment' };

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

// Phrases that narrate a comment's edit history instead of the code as it is. Each needs a subject or a
// past tense, since the bare words also describe the code ("the key used to index", "the cursor is
// moved to the end", "released once it is no longer used")
const NARRATION = new RegExp([
    String.raw`\b(we|this|it|that|they|which) used to\b`,
    String.raw`\bused to be\b`,
    String.raw`\bpreviously`,
    String.raw`\bprevious (version|implementation|approach|impl|code|logic)`,
    String.raw`\bchanged from`,
    String.raw`\bswitched (from|away from)`,
    String.raw`\bmigrated (from|away)`,
    String.raw`\bupgraded (from|to)\b`,
    String.raw`\breplaced (the old|the previous)`,
    String.raw`\breplaces the old`,
    String.raw`\bformerly`,
    String.raw`\boriginally (this|we|it|the)`,
    String.raw`\bin the past`,
    String.raw`\bold (approach|version|way|implementation|impl|code|method|logic)`,
    String.raw`\blegacy (approach|version|impl|implementation|code)`,
    String.raw`\bdeprecated in favor`,
    String.raw`(?<!\b(once|when|whenever|until|if|while|after)\s(\w+\s){0,3})\bno longer (needed|used|necessary|required|exists)`,
    String.raw`\bhistorically`,
    String.raw`\bv[0-9]+ (did|failed|broke|implemented|was)`,
    String.raw`\bmoved (here|there|from|away)\b`,
    String.raw`\b(was|were|been) moved\b`,
    String.raw`\bwas removed\b`,
    String.raw`\bdropped now\b`,
    String.raw`\bnow dropped\b`,
].join('|'), 'i');

const PRAGMA = /^(?:\/\/\/\s*<|(?:\/\/|\/\*)\s*(?:@ts-|(?:es|ox)lint-(?:disable|enable)))/;


const check = (program: ts.Program, raw: unknown): Diagnostic[] => {
    let diagnostics: Diagnostic[] = [],
        files = getEntrySourceFiles(program),
        options = { ...DEFAULTS, ...(raw as Partial<Options>) };

    for (let i = 0, n = files.length; i < n; i++) {
        let sf = files[i]!,
            starts = computeLineStarts(sf.text),
            comments = scan(sf, starts),
            groups = group(comments);

        for (let j = 0, m = groups.length; j < m; j++) {
            let { end, first, kind, lines, pos } = groups[j]!;

            if (lines <= options[kind]) {
                continue;
            }

            diagnostics.push({
                channel: 'comments',
                location: { column: pos - starts[first]! + 1, end, fileName: sf.fileName, line: first + 1, pos },
                message: `${LABELS[kind]} spans ${lines} lines; the ${kind} max is ${options[kind]}. Cut the comment or move the rationale to the commit message.`,
                related: [],
            });
        }

        for (let j = 0, m = comments.length; j < m; j++) {
            let { end, first, pos } = comments[j]!;

            if (!NARRATION.test(sf.text.slice(pos, end))) {
                continue;
            }

            diagnostics.push({
                channel: 'comments',
                location: { column: pos - starts[first]! + 1, end, fileName: sf.fileName, line: first + 1, pos },
                message: 'comment narrates edit history; comments describe the code as it is. Remove it or move it to the commit message.',
                related: [],
            });
        }
    }

    return diagnostics;
};


function group(comments: Comment[]): Group[] {
    let groups: Group[] = [],
        open: Group | undefined;

    for (let i = 0, n = comments.length; i < n; i++) {
        let comment = comments[i]!,
            joinable = comment.kind === 'line' && !comment.trailing;

        if (joinable && open && open.last + 1 === comment.first) {
            open.end = comment.end;
            open.last = comment.first;
            open.lines++;
            continue;
        }

        let next = { end: comment.end, first: comment.first, kind: comment.kind, last: comment.last, lines: comment.last - comment.first + 1, pos: comment.pos };

        groups.push(next);
        open = joinable ? next : undefined;
    }

    return groups;
}

// Start -> end of every literal token, so the scanner skips what it cannot disambiguate alone (regex, template, JSX text)
function literals(sf: ts.SourceFile): Map<number, number> {
    let out = new Map<number, number>(),
        text = sf.text,
        visit = (node: ts.Node): void => {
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


const scan = (sf: ts.SourceFile, starts: number[]): Comment[] => {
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

        let first = location.lineOf(starts, pos);

        comments.push({
            end,
            first,
            kind: kind === SyntaxKind.SingleLineCommentTrivia ? 'line' : text.charCodeAt(pos + 2) === 42 && end - pos > 4 ? 'jsdoc' : 'block',
            last: location.lineOf(starts, end - 1),
            pos,
            trailing: text.slice(starts[first], pos).trim() !== '',
        });
    }

    return comments;
};


export default { check, scan };
