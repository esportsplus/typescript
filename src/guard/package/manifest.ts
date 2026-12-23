import { computeLineStarts } from 'typescript/ast/scanner';

import type { SourceLocation } from '../kernel/types';

import fs from 'fs';
import location from '../kernel/location';
import path from 'path';


type Cursor = {
    at: number;
    readonly spans: Map<string, Span>;
    readonly text: string;
};

type Manifest = {
    readonly data: Readonly<Record<string, unknown>>;
    readonly file: string;
    // Why the file is unusable (not JSON, not an object); `data` is empty then
    readonly invalid?: string;
    // The key at `keys`, else its nearest present ancestor, else the document start
    locate(...keys: string[]): SourceLocation;
};

type Span = {
    end: number;
    pos: number;
};


const SEPARATOR = '\0';

const SPACE = /\s/;


function elements(cursor: Cursor, keys: string[]): void {
    cursor.at++;
    space(cursor);

    for (let index = 0; cursor.text[cursor.at] !== ']'; index++) {
        value(cursor, [...keys, String(index)]);
        separator(cursor);
    }

    cursor.at++;
}


const isRecord = (value: unknown): value is Record<string, unknown> => {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
};


// Every string in `value`, however nested
const leaves = (value: unknown): string[] => {
    if (typeof value === 'string') {
        return [value];
    }

    return Array.isArray(value) || isRecord(value) ? Object.values(value).flatMap(leaves) : [];
};


function members(cursor: Cursor, keys: string[]): void {
    cursor.at++;
    space(cursor);

    while (cursor.text[cursor.at] !== '}') {
        let pos = cursor.at,
            key = string(cursor),
            at = [...keys, key];

        cursor.spans.set(at.join(SEPARATOR), { end: cursor.at, pos });
        space(cursor);
        cursor.at++;
        value(cursor, at);
        separator(cursor);
    }

    cursor.at++;
}

function separator(cursor: Cursor): void {
    space(cursor);

    if (cursor.text[cursor.at] === ',') {
        cursor.at++;
        space(cursor);
    }
}

function space(cursor: Cursor): void {
    while (SPACE.test(cursor.text.charAt(cursor.at))) {
        cursor.at++;
    }
}

function string(cursor: Cursor): string {
    let start = cursor.at;

    for (cursor.at++; cursor.text[cursor.at] !== '"'; cursor.at++) {
        if (cursor.text[cursor.at] === '\\') {
            cursor.at++;
        }
    }

    cursor.at++;

    return String(JSON.parse(cursor.text.slice(start, cursor.at)) as unknown);
}

// Walks text JSON.parse accepted, so every token is well formed
function value(cursor: Cursor, keys: string[]): void {
    space(cursor);

    let char = cursor.text[cursor.at];

    if (char === '{') {
        members(cursor, keys);
    }
    else if (char === '[') {
        elements(cursor, keys);
    }
    else if (char === '"') {
        string(cursor);
    }
    else {
        while (cursor.at < cursor.text.length && !',]}'.includes(cursor.text[cursor.at]!) && !SPACE.test(cursor.text[cursor.at]!)) {
            cursor.at++;
        }
    }
}


// `<directory>/package.json`, or undefined when there is none
const load = (directory: string): Manifest | undefined => {
    let file = path.join(directory, 'package.json').replace(/\\/g, '/');

    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
        return undefined;
    }

    let text = fs.readFileSync(file, 'utf8'),
        invalid: string | undefined,
        parsed: unknown,
        spans = new Map<string, Span>(),
        starts = computeLineStarts(text);

    try {
        parsed = JSON.parse(text.replace(/^\uFEFF/, '')) as unknown;
    }
    catch (error) {
        invalid = `package.json is not valid JSON (${String(error)})`;
    }

    let locate = (...keys: string[]): SourceLocation => {
        for (let n = keys.length; n > 0; n--) {
            let span = spans.get(keys.slice(0, n).join(SEPARATOR));

            if (span) {
                return location.at(file, starts, span.pos, span.end);
            }
        }

        return location.at(file, starts, 0, 0);
    };

    if (invalid !== undefined || !isRecord(parsed)) {
        return { data: {}, file, invalid: invalid ?? 'package.json must be a JSON object', locate };
    }

    value({ at: 0, spans, text }, []);

    return { data: parsed, file, locate };
};


export default { isRecord, leaves, load };
export type { Manifest };
