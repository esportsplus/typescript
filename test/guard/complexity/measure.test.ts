import { beforeAll, describe, expect, it } from 'vitest';

import { scoresOf } from './fixture';


// Cognitive scores are hand-computed from the SonarSource whitepaper (G. Ann Campbell, "Cognitive
// Complexity"); the trailing comments are the increments, `(n)` marking a nesting increment
let sources: Record<string, string> = {
    'functions.ts': `
// The if is +1 to outer; the callback is scored on its own: its if sits under outer's if and the
// function boundary, so +3 (2)
export function outer(xs: boolean[]) {
    if (xs.length) {
        xs.forEach(function callback(x) {
            if (x) {
                void 0;
            }
        });
    }
}

// A function at the top of a method is nested once: if +2 (1) in the arrow, 0 in the method
export class Holder {
    method(xs: boolean[]) {
        let inner = (x: boolean) => {
            if (x) {
                return 1;
            }
            return 0;
        };
        return xs.map(inner);
    }
}

// Recursion +1, the ternary +1: 2
export function fact(n: number): number {
    return n <= 1 ? 1 : n * fact(n - 1);
}

// Recursion through this.name in a method: +1
export class Tree {
    walk(n: number): number {
        return this.walk(n);
    }
}

// Cyclomatic, per ESLint/oxlint classic: 1; defaults a = 1, b = 2, {} +3; c?.d +1, ?.() +1;
// ??= +1; || +1; ternary +1: 9
export function cyclomatic(a = 1, { b = 2 } = {}, c?: { d?: () => void }) {
    c?.d?.();
    let x: number | undefined;
    x ??= 1;
    return a || b ? x : 2;
}

// Each non-default case +1, default free; catch +1: 1 + 2 + 1 = 4
export function cases(n: number) {
    try {
        switch (n) {
            case 1:
                return 'a';
            case 2:
                return 'b';
            default:
                return 'c';
        }
    }
    catch {
        return 'd';
    }
}

// Shorthand destructuring default +1; for-in +1, while +1, do +1: 5
export function assorted(o: Record<string, number>) {
    let a: number;
    ({ a = 1 } = o);
    for (let k in o) {
        while (o[k]! > a) {
            do {
                o[k]!--;
            } while (o[k]! > 100);
        }
    }
}

// A nested function's branches are its own: parent 1, nested 2
export function parent() {
    return function child(a: boolean) {
        return a ? 1 : 0;
    };
}
`,
    'sonar.ts': `
// Whitepaper example: 7
export function sumOfPrimes(max: number) {
    let total = 0;
    OUT: for (let i = 1; i <= max; ++i) {       // +1
        for (let j = 2; j < i; ++j) {            // +2 (1)
            if (i % j == 0) {                    // +3 (2)
                continue OUT;                    // +1
            }
        }
        total += i;
    }
    return total;
}

// Whitepaper example: 1, however many cases
export function getWords(number: number) {
    switch (number) {                           // +1
        case 1:
            return 'one';
        case 2:
            return 'a couple';
        case 3:
            return 'a few';
        default:
            return 'lots';
    }
}

// Whitepaper example (overriddenSymbolFrom, ported from Java): 19
export function overriddenSymbolFrom(classType: any) {
    if (classType.isUnknown()) {                                // +1
        return null;
    }
    let unknownFound = false;
    for (let symbol of classType.members) {                     // +1
        if (symbol.isKind && !symbol.isStatic) {                // +2 (1), +1 &&
            if (canOverride(symbol)) {                          // +3 (2)
                let overriding = checkOverriding(symbol);
                if (overriding === null) {                      // +4 (3)
                    if (!unknownFound) {                        // +5 (4)
                        unknownFound = true;
                    }
                }
                else if (overriding) {                          // +1
                    return symbol;
                }
            }
        }
    }
    if (unknownFound) {                                         // +1
        return null;
    }
    return null;
}

declare function canOverride(symbol: unknown): boolean;
declare function checkOverriding(symbol: unknown): unknown;
`,
    'structures.ts': `
// Each run of like operators is +1: && | || | && is 3
export function sequences(a: boolean, b: boolean, c: boolean, d: boolean, e: boolean, f: boolean) {
    return a && b && c || d || e && f;
}

// Parentheses are transparent but negation ends a sequence, as SonarJS flattens: && and || are 2,
// and the negated (b && c) is its own sequence, +1: 3
export function grouped(a: boolean, b: boolean, c: boolean, d: boolean) {
    return a && !(b && c) || d;
}

// ?? is a logical operator too: 1
export function coalesce(a?: number, b?: number, c?: number) {
    return a ?? b ?? c;
}

// if +1, else if +1, else +1: 3
export function chain(a: boolean, b: boolean) {
    if (a) {
        return 1;
    }
    else if (b) {
        return 2;
    }
    else {
        return 3;
    }
}

// for +1; inside it if +2 (1), else if +1, else +1: 5
export function chainInLoop(xs: boolean[], b: boolean) {
    for (let x of xs) {
        if (x) {
            continue;
        }
        else if (b) {
            break;
        }
        else {
            return;
        }
    }
}

// Nested ternary: +1, then +2 (1): 3
export function ternaries(a: boolean, b: boolean) {
    return a ? 1 : b ? 2 : 3;
}

// try neither increments nor nests: if +1; catch +1; if in catch +2 (1): 4
export function tryCatch(a: boolean, b: boolean) {
    try {
        if (a) {
            throw new Error('a');
        }
    }
    catch {
        if (b) {
            return;
        }
    }
    finally {
        void 0;
    }
}

// while +1; do +2 (1); unlabelled break is free: 3
export function loops(n: number) {
    while (n > 0) {
        do {
            n--;
            break;
        } while (n > 10);
    }
}

// for +1, for +2 (1), if +3 (2), labelled break +1: 7
export function labelled(xs: number[][]) {
    outer: for (let row of xs) {
        for (let cell of row) {
            if (cell) {
                break outer;
            }
        }
    }
}
`,
};


let scores: ReturnType<typeof scoresOf>;

beforeAll(() => {
    scores = scoresOf(sources);
});


describe('complexity — cognitive, whitepaper examples', () => {
    it('scores sumOfPrimes 7', () => {
        expect(scores['sumOfPrimes']!.cognitive).toBe(7);
    });

    it('scores a switch 1, however many cases', () => {
        expect(scores['getWords']!.cognitive).toBe(1);
    });

    it('scores overriddenSymbolFrom 19', () => {
        expect(scores['overriddenSymbolFrom']!.cognitive).toBe(19);
    });
});

describe('complexity — cognitive, structures', () => {
    it.each([
        ['sequences', 3],
        ['grouped', 3],
        ['coalesce', 1],
        ['chain', 3],
        ['chainInLoop', 5],
        ['ternaries', 3],
        ['tryCatch', 4],
        ['loops', 3],
        ['labelled', 7],
    ])('scores %s %i', (name, expected) => {
        expect(scores[name]!.cognitive).toBe(expected);
    });
});

describe('complexity — cognitive, functions', () => {
    it('scores a nested function on its own, nested under its enclosing structures', () => {
        expect(scores['outer']!.cognitive).toBe(1);
        expect(scores['callback']!.cognitive).toBe(3);
    });

    it('nests a function at the top of a method once', () => {
        expect(scores['method']!.cognitive).toBe(0);
        expect(scores['inner']!.cognitive).toBe(2);
    });

    it('adds 1 for a direct recursive call', () => {
        expect(scores['fact']!.cognitive).toBe(2);
        expect(scores['walk']!.cognitive).toBe(1);
    });
});

describe('complexity — cyclomatic', () => {
    it.each([
        ['sumOfPrimes', 4],
        ['getWords', 4],
        ['overriddenSymbolFrom', 10],
        ['sequences', 6],
        ['chain', 3],
        ['tryCatch', 4],
        ['cyclomatic', 9],
        ['cases', 4],
        ['assorted', 5],
        ['parent', 1],
        ['child', 2],
    ])('counts %s %i', (name, expected) => {
        expect(scores[name]!.cyclomatic).toBe(expected);
    });
});
