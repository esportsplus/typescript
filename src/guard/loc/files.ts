import path from 'path';


type Limits = {
    error: number;
    target?: number;
    warn: number;
    width?: number;
};

type Rule = Limits & {
    basename: boolean;
    pattern: string;
    test: RegExp;
};


const BACKSLASH = /\\/g;

// TS/JS limits when `loc` sets none; a `loc.files` entry without a width takes the top-level one
const DEFAULTS: Readonly<Required<Limits>> = { error: 1000, target: 500, warn: 800, width: 120 };

const GLOB = /[*?{]/;

const SPECIAL = /[$()*+.?[\]\\^{|}]/g;


function escape(text: string): string {
    return text.replace(SPECIAL, '\\$&');
}

// `**/` any directories (none included), `**` anything, `*` within one segment, `?` one character,
// `{a,b}` alternatives; everything else is literal
function glob(pattern: string): RegExp {
    let depth = 0,
        source = '';

    for (let i = 0, n = pattern.length; i < n; i++) {
        let char = pattern[i]!;

        if (char === '*') {
            if (pattern[i + 1] === '*') {
                if (pattern[i + 2] === '/') {
                    source += '(?:.*/)?';
                    i += 2;
                }
                else {
                    source += '.*';
                    i++;
                }
            }
            else {
                source += '[^/]*';
            }
        }
        else if (char === '?') {
            source += '[^/]';
        }
        else if (char === '{') {
            depth++;
            source += '(?:';
        }
        else if (char === '}' && depth > 0) {
            depth--;
            source += ')';
        }
        else if (char === ',' && depth > 0) {
            source += '|';
        }
        else {
            source += escape(char);
        }
    }

    return new RegExp('^' + source + '$');
}


// A key without glob characters or a slash is an extension (`scss`, `.scss`, `.module.scss`); a glob
// without a slash matches the file name, one with a slash the path relative to the project root
const compile = (files: unknown): Rule[] => {
    let rules: Rule[] = [];

    if (typeof files !== 'object' || files === null) {
        return rules;
    }

    for (let [pattern, limits] of Object.entries(files as Record<string, Limits | null>)) {
        if (limits === null || limits === undefined) {
            continue;
        }

        let basename = !pattern.includes('/'),
            test = basename && !GLOB.test(pattern)
                ? new RegExp('^.+' + escape(pattern.startsWith('.') ? pattern : '.' + pattern) + '$')
                : glob(pattern.startsWith('./') ? pattern.slice(2) : pattern);

        rules.push({
            basename,
            error: limits.error,
            pattern,
            target: limits.target ?? undefined,
            test,
            warn: limits.warn,
            width: limits.width ?? undefined,
        });
    }

    return rules;
};

// The last matching rule wins, so a narrower pattern written after a broad one (or added by an
// extending config) overrides it
const match = (rules: ReadonlyArray<Rule>, fileName: string, projectRoot: string): Rule | undefined => {
    let name: string | undefined,
        relative: string | undefined;

    for (let i = rules.length - 1; i >= 0; i--) {
        let rule = rules[i]!;

        if (rule.basename) {
            name ??= path.basename(fileName);

            if (rule.test.test(name)) {
                return rule;
            }
        }
        else {
            relative ??= path.relative(projectRoot, fileName).replace(BACKSLASH, '/');

            if (rule.test.test(relative)) {
                return rule;
            }
        }
    }

    return undefined;
};


export default { compile, DEFAULTS, match };
export type { Limits };
