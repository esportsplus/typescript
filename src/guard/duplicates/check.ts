import { createHash } from 'node:crypto';
import { forEachChild, getEntrySourceFiles, isIdentifier, isPrivateIdentifier, SyntaxKind } from '../adapter';
import { isFunctionLike } from '../kernel/ids';

import type * as ts from '../adapter';
import type { Diagnostic, DiagnosticRelated, SourceLocation } from '../kernel/types';


type Unit = {
    end: number;
    fileName: string;
    function: boolean;
    location: SourceLocation;
    pos: number;
    statements: number;
};


// Statements counted recursively through the unit. Getters, guards and one-liners
// sit at 1-3; at 4-5, test cases that differ only in their inputs (one
// arrange/act/assert shape, normalized literals) dominate the matches.
const DEFAULT_MIN = 6;


function add(map: Map<string, Unit[]>, key: string, unit: Unit): void {
    let units = map.get(key);

    if (units) {
        units.push(unit);
    }
    else {
        map.set(key, [unit]);
    }
}


const check = (program: ts.Program, options: unknown): Diagnostic[] => {
    let clones: Unit[][] = [],
        diagnostics: Diagnostic[] = [],
        files = getEntrySourceFiles(program),
        groups = new Map<string, Unit[]>(),
        min = minOf(options),
        reported = new Map<string, Unit[]>();

    for (let i = 0, n = files.length; i < n; i++) {
        collect(files[i]!, min, groups);
    }

    for (let units of groups.values()) {
        if (units.length > 1) {
            clones.push(units.sort(order));
        }
    }

    clones.sort((a, b) => (b[0]!.statements - a[0]!.statements) || order(a[0]!, b[0]!));

    for (let i = 0, n = clones.length; i < n; i++) {
        let units = clones[i]!;

        if (units.every((unit) => covered(unit, reported))) {
            continue;
        }

        let related: DiagnosticRelated[] = [];

        for (let j = 0, m = units.length; j < m; j++) {
            let unit = units[j]!;

            add(reported, unit.fileName, unit);

            if (j > 0) {
                related.push({ location: unit.location, message: `duplicate ${describe(unit)}` });
            }
        }

        let first = units[0]!;

        diagnostics.push({
            channel: 'duplicates',
            location: first.location,
            message: `${describe(first)} of ${first.statements} statements is duplicated in ${related.length} other ${related.length === 1 ? 'place' : 'places'} (identifiers and literals aside); extract the shared logic.`,
            related
        });
    }

    return diagnostics;
};


function collect(sf: ts.SourceFile, min: number, groups: Map<string, Unit[]>): void {
    let visit = (node: ts.Node): undefined => {
        let body: ts.Node | undefined;

        if (isFunctionLike(node)) {
            let block = (node as { body?: ts.Node }).body;

            if (block && block.kind === SyntaxKind.Block) {
                body = block;
            }
        }
        else if (node.kind === SyntaxKind.Block && !isFunctionLike(node.parent)) {
            body = node;
        }

        if (body) {
            let statements = countStatements(body);

            if (statements >= min) {
                add(groups, fingerprint(body), {
                    end: body.getEnd(),
                    fileName: sf.fileName,
                    function: node !== body,
                    location: locate(node, sf),
                    pos: node.getStart(sf),
                    statements
                });
            }
        }

        forEachChild(node, visit);

        return undefined;
    };

    forEachChild(sf, visit);
}

function countStatements(node: ts.Node): number {
    let count = node.kind >= SyntaxKind.FirstStatement && node.kind <= SyntaxKind.LastStatement ? 1 : 0;

    forEachChild(node, (child) => {
        count += countStatements(child);

        return undefined;
    });

    return count;
}

// The body of a cloned function repeats every block it holds; reporting those
// blocks again only restates the outer finding.
function covered(unit: Unit, reported: Map<string, Unit[]>): boolean {
    let ranges = reported.get(unit.fileName);

    if (!ranges) {
        return false;
    }

    for (let i = 0, n = ranges.length; i < n; i++) {
        let range = ranges[i]!;

        if (range.pos <= unit.pos && unit.end <= range.end) {
            return true;
        }
    }

    return false;
}

function describe(unit: Unit): string {
    return unit.function ? 'function body' : 'block';
}


// Identifiers are numbered by first appearance within the unit, so a renamed
// copy matches while `a + a` still differs from `a + b`. Literals keep only their
// kind. Unary operators are fields, not child tokens, so `!x` and `-x` need them read.
// `exact` keeps names and literal values: only a verbatim copy, layout aside, matches.
const fingerprint = (body: ts.Node, exact = false): string => {
    let names = new Map<string, number>(),
        parts: string[] = [];

    let visit = (node: ts.Node): undefined => {
        let kind = node.kind;

        if (isIdentifier(node) || isPrivateIdentifier(node)) {
            let text = node.text,
                index = names.get(text);

            if (index === undefined) {
                index = names.size;
                names.set(text, index);
            }

            parts.push(exact ? `$${text}` : `$${index}`);

            return undefined;
        }

        if (isLiteral(kind)) {
            parts.push(exact && 'text' in node ? `#${kind}:${String(node.text)}` : `#${kind}`);

            return undefined;
        }

        parts.push('operator' in node && typeof node.operator === 'number' ? `${kind}:${node.operator}(` : `${kind}(`);
        forEachChild(node, visit);
        parts.push(')');

        return undefined;
    };

    visit(body);

    return createHash('sha1').update(parts.join(' ')).digest('base64');
};


function isLiteral(kind: SyntaxKind): boolean {
    return (kind >= SyntaxKind.FirstLiteralToken && kind <= SyntaxKind.LastLiteralToken)
        || kind === SyntaxKind.TemplateHead
        || kind === SyntaxKind.TemplateMiddle
        || kind === SyntaxKind.TemplateTail;
}

// The finding spans the copy's first line: spanning the whole copy would paint every line of it.
function locate(node: ts.Node, sf: ts.SourceFile): SourceLocation {
    let pos = node.getStart(sf),
        { character, line } = sf.getLineAndCharacterOfPosition(pos),
        end = node.getEnd(),
        newline = sf.text.indexOf('\n', pos);

    return {
        column: character + 1,
        end: newline !== -1 && newline < end ? newline : end,
        fileName: sf.fileName,
        line: line + 1,
        pos
    };
}

function minOf(options: unknown): number {
    return typeof options === 'object' && options !== null && 'min' in options && typeof options.min === 'number'
        ? options.min
        : DEFAULT_MIN;
}

function order(a: Unit, b: Unit): number {
    if (a.fileName !== b.fileName) {
        return a.fileName < b.fileName ? -1 : 1;
    }

    return a.pos - b.pos;
}


export default { check, DEFAULT_MIN, fingerprint };
