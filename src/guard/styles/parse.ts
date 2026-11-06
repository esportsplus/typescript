type Block = {
    readonly children: Block[];
    readonly declarations: Declaration[];
    readonly parent: Block | undefined;
    // The selector or at-rule before the block's body, trimmed; '' at the root
    readonly prelude: string;
};

type Declaration = {
    readonly end: number;
    readonly pos: number;
    // Lowercased
    readonly property: string;
    readonly value: string;
    readonly valuePos: number;
};

type Family = 'css' | 'less' | 'sass' | 'scss';


const PROPERTY = /^-?[a-z][a-z0-9-]*$/;

const SPACE = /\s/;

// Statements that are not declarations: Sass `$var:`, Less `@var:` and at-rules, Sass `+mixin` / `=mixin`
const STATEMENT = /^[$@+=]/;

const URL = /url\(/iy;


function blank(text: string, family: Family): string {
    let out = text.split(''),
        i = 0;

    while (i < text.length) {
        let char = text[i]!,
            next = text[i + 1],
            end = i + 1;

        // `//` comments are Sass and Less only
        if (char === '/' && (next === '*' || (next === '/' && family !== 'css'))) {
            end = commentEnd(text, i, family === 'sass');
            wipe(out, i, end, ' ');
        }
        else if (char === '"' || char === '\'') {
            let close = stringEnd(text, i);

            wipe(out, i + 1, close, '_');
            end = text[close] === char ? close + 1 : close;
        }
        else if ((URL.lastIndex = i, URL.test(text))) {
            end = text.indexOf(')', i);
            end = end === -1 ? text.length : end;
            wipe(out, i + 4, end, '_');
        }

        i = end;
    }

    return out.join('');
}

// Brace syntax: `{` opens a block, `}` closes one, `;` ends a statement, outside `#{…}`/`@{…}` interpolation and parentheses
function braces(code: string): Block {
    let root = block('', undefined),
        current = root,
        nested = 0,
        start = 0;

    for (let i = 0, n = code.length; i < n; i++) {
        let char = code[i]!;

        if (char === '(' || ((char === '#' || char === '@') && code[i + 1] === '{')) {
            nested++;
            i += char === '(' ? 0 : 1;
        }
        else if (nested > 0) {
            nested -= char === ')' || char === '}' ? 1 : 0;
        }
        else if (char === '{') {
            current = block(code.slice(start, i).trim(), current);
            start = i + 1;
        }
        else if (char === ';' || char === '}') {
            statement(current, code, start, i);
            current = char === '}' ? current.parent ?? root : current;
            start = i + 1;
        }
    }

    statement(current, code, start, code.length);

    return root;
}

function block(prelude: string, parent: Block | undefined): Block {
    let created: Block = { children: [], declarations: [], parent, prelude };

    parent?.children.push(created);

    return created;
}

// `/*` runs to `*/`, `//` to the line end; in the indented syntax a comment opening its line also takes the
// lines indented under it, closed or not
function commentEnd(text: string, pos: number, indented: boolean): number {
    let block = text[pos + 1] === '*',
        close = block ? text.indexOf('*/', pos + 2) : -1,
        start = text.lastIndexOf('\n', pos) + 1,
        end = close === -1 ? (block ? text.length : lineEnd(text, pos)) : close + 2;

    if (!indented || text.slice(start, pos).trim() !== '') {
        return end;
    }

    let indent = indentOf(text, start);

    end = lineEnd(text, end === text.length ? start : end);

    while (end < text.length) {
        let next = lineEnd(text, end + 1);

        if (text.slice(end + 1, next).trim() !== '' && indentOf(text, end + 1) <= indent) {
            break;
        }

        end = next;
    }

    return end;
}

// Indented syntax: a line with lines indented under it opens a block, any other line is a statement
function indentation(code: string): Block {
    let root = block('', undefined),
        lines: [number, number, number][] = [],
        stack: [number, Block][] = [[-1, root]];

    for (let pos = 0; pos < code.length; pos = lineEnd(code, pos) + 1) {
        if (code.slice(pos, lineEnd(code, pos)).trim() !== '') {
            lines.push([pos, lineEnd(code, pos), indentOf(code, pos)]);
        }
    }

    for (let i = 0, n = lines.length; i < n; i++) {
        let [pos, end, indent] = lines[i]!;

        while (stack.at(-1)![0] >= indent) {
            stack.pop();
        }

        let parent = stack.at(-1)![1];

        if ((lines[i + 1]?.[2] ?? -1) > indent) {
            stack.push([indent, block(code.slice(pos, end).trim(), parent)]);
        }
        else {
            statement(parent, code, pos, end);
        }
    }

    return root;
}

function indentOf(text: string, pos: number): number {
    let i = pos;

    while (text[i] === ' ' || text[i] === '\t') {
        i++;
    }

    return i - pos;
}

function lineEnd(text: string, pos: number): number {
    let end = text.indexOf('\n', pos);

    return end === -1 ? text.length : end;
}

// `property: value` as a declaration; anything else is left alone
function statement(parent: Block, code: string, start: number, end: number): void {
    let segment = code.slice(start, end),
        offset = segment.length - segment.trimStart().length,
        text = segment.trim(),
        colon = text.indexOf(':');

    if (colon === -1 || STATEMENT.test(text)) {
        return;
    }

    let property = text.slice(0, colon).trim().toLowerCase(),
        raw = text.slice(colon + 1),
        value = raw.trim();

    if (!PROPERTY.test(property)) {
        return;
    }

    let pos = start + offset;

    parent.declarations.push({ end: pos + text.length, pos, property, value, valuePos: pos + colon + 1 + raw.length - raw.trimStart().length });
}

// The closing quote; an unterminated string ends at the line end
function stringEnd(text: string, pos: number): number {
    let quote = text[pos];

    for (let i = pos + 1, n = text.length; i < n; i++) {
        let char = text[i];

        if (char === '\\') {
            i++;
        }
        else if (char === quote || char === '\n') {
            return i;
        }
    }

    return text.length;
}

function wipe(out: string[], from: number, to: number, fill: string): void {
    for (let i = from; i < to; i++) {
        if (!SPACE.test(out[i]!)) {
            out[i] = fill;
        }
    }
}


// The stylesheet's blocks and declarations at their source offsets; comments, strings and `url()` bodies are
// blanked first, so nothing inside them reads as structure or as a value
const parse = (text: string, family: Family): Block => {
    let code = blank(text, family);

    return family === 'sass' ? indentation(code) : braces(code);
};


export default { parse };
export type { Block, Declaration, Family };
