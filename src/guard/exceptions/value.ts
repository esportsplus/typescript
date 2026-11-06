import * as ts from '../adapter';

import { constituents } from '../kernel/ast';
import { locationOf } from '../kernel/ids';


// One `throw` site a type escaped from: enough to render and jump to it inline.
type ExceptionOrigin  = {
    readonly fileName: string;
    readonly pos: number;
    readonly end: number;
    readonly line: number; // 1-based
    readonly column: number; // 1-based
    readonly text: string; // the throw statement source, one line, truncated
};

// The exceptions lattice: a set of error type references keyed by a stable canonical
// identity, or TOP ("an unknown error") which absorbs everything. `origins` runs
// in parallel with `types` (same keys) so each escaping type carries the throw
// site(s) it came from, propagated across the call graph.
type ExceptionsValue  = {
    readonly top: boolean;
    readonly types: ReadonlyMap<string, string>; // canonical key -> display name
    readonly origins: ReadonlyMap<string, ReadonlyArray<ExceptionOrigin>>; // key -> throw sites
};


// Reserved key/display for `any`/`unknown` thrown values, which collapse to TOP.
const TOP_KEY = '\u0000top';

const TOP_DISPLAY = 'an unknown error';

// Cap on distinct types before a set widens to TOP (termination + noise control).
const WIDEN_CAP = 8;

// Cap on retained origin sites per type (a few examples suffice).
const ORIGIN_CAP = 4;

const NO_ORIGINS: ReadonlyMap<
    string,
    ReadonlyArray<ExceptionOrigin>
> = new Map();


function originId(o: ExceptionOrigin): string {
    return `${o.fileName}:${o.pos}`;
}

function mergeOrigins(
    a: ReadonlyMap<string, ReadonlyArray<ExceptionOrigin>>,
    b: ReadonlyMap<string, ReadonlyArray<ExceptionOrigin>>,
): Map<string, ReadonlyArray<ExceptionOrigin>> {
    let m = new Map<string, ReadonlyArray<ExceptionOrigin>>(a);
    for (let [k, list] of b) {
        let prev = m.get(k);
        if (!prev) {
            m.set(k, list.slice(0, ORIGIN_CAP));
            continue;
        }

        let seen = new Set(prev.map(originId)),
            out = [...prev];
        for (let o of list) {
            if (!seen.has(originId(o)) && out.length < ORIGIN_CAP) {
                seen.add(originId(o));
                out.push(o);
            }
        }

        m.set(k, out);
    }

    return m;
}


const bottom = (): ExceptionsValue => {
    return { origins: NO_ORIGINS, top: false, types: new Map() };
};

const top = (): ExceptionsValue => {
    return { origins: NO_ORIGINS, top: true, types: new Map() };
};

const single = (key: string, display: string): ExceptionsValue => {
    return {
        origins: NO_ORIGINS,
        top: false,
        types: new Map([[key, display]]),
    };
};

// Attach a throw site to every type currently in `v` — used where a `throw`
// statement produces `v`, so the site rides along as the value propagates.
const withOrigin = (
    v: ExceptionsValue,
    origin: ExceptionOrigin,
): ExceptionsValue => {
    if (v.top) return v;
    let origins = new Map<string, ReadonlyArray<ExceptionOrigin>>(v.origins);
    for (let k of v.types.keys()) {
        let prev = origins.get(k) ?? [];
        if (prev.some((o) => originId(o) === originId(origin))) continue;
        origins.set(k, prev.length < ORIGIN_CAP ? [...prev, origin] : prev);
    }

    return { origins, top: false, types: v.types };
};

// Every distinct origin across all types, deduped — the diagnostic's throw list.
const originsOf = (v: ExceptionsValue): ReadonlyArray<ExceptionOrigin> => {
    let out: ExceptionOrigin[] = [],
        seen = new Set<string>();
    for (let list of v.origins.values()) {
        for (let o of list) {
            if (!seen.has(originId(o))) {
                seen.add(originId(o));
                out.push(o);
            }
        }
    }

    return out;
};

const join = (a: ExceptionsValue, b: ExceptionsValue): ExceptionsValue => {
    if (a.top || b.top) return top();
    let m = new Map(a.types);
    for (let [k, d] of b.types) if (!m.has(k)) m.set(k, d);
    // Hard cap: any set that grows past WIDEN_CAP collapses to TOP immediately,
    // even in a single pass (a function that directly throws 9 types never waits
    // for the fixpoint's `widen`).
    if (m.size > WIDEN_CAP) return top();
    return {
        origins: mergeOrigins(a.origins, b.origins),
        top: false,
        types: m,
    };
};

const equals = (a: ExceptionsValue, b: ExceptionsValue): boolean => {
    if (a.top || b.top) return a.top === b.top;
    if (a.types.size !== b.types.size) return false;
    for (let k of a.types.keys()) if (!b.types.has(k)) return false;
    return true;
};

// Cap at WIDEN_CAP distinct types; on overflow or after 3 growing rounds, TOP.
const widen = (
    prev: ExceptionsValue,
    next: ExceptionsValue,
    round: number,
): ExceptionsValue => {
    if (next.top) return next;
    if (next.types.size > WIDEN_CAP) return top();
    if (round >= 3 && !prev.top && next.types.size > prev.types.size)
        return top();
    return next;
};

// Catch discharge: TOP minus anything stays TOP (an unknown error is never fully
// handled by a finite catch); a finite set drops the discharged keys.
const subtract = (
    a: ExceptionsValue,
    keys: ReadonlySet<string>,
): ExceptionsValue => {
    if (a.top) return a;
    let m = new Map<string, string>(),
        origins = new Map<string, ReadonlyArray<ExceptionOrigin>>();
    for (let [k, d] of a.types) {
        if (keys.has(k)) continue;
        m.set(k, d);
        let o = a.origins.get(k);
        if (o) origins.set(k, o);
    }

    return { origins, top: false, types: m };
};

const isEmpty = (v: ExceptionsValue): boolean => {
    return !v.top && v.types.size === 0;
};

// Human-readable rendering for diagnostics/hovers.
const render = (v: ExceptionsValue): string => {
    if (v.top) return TOP_DISPLAY;
    return Array.from(v.types.values()).sort().join(' | ');
};

const originOf = (
    node: ts.Node,
    sourceFile: ts.SourceFile,
    fileName: string = sourceFile.fileName,
): ExceptionOrigin => {
    let location = locationOf(node, sourceFile),
        text = node.getText(sourceFile).replace(/\s+/g, ' ').trim();
    return {
        ...location,
        fileName,
        text: text.length > 120 ? `${text.slice(0, 117)}…` : text,
    };
};


function basename(p: string): string {
    let i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
    return i >= 0 ? p.slice(i + 1) : p;
}


// Canonical identity for a single (non-union) type: `<decl-file-basename>:<qname>`
// from its symbol (stable across runs and serializable), falling back to the
// checker's textual rendering. `any`/`unknown` become TOP.
const refOfType = (
    checker: ts.TypeChecker,
    t: ts.Type,
): { top: true } | { top: false; key: string; display: string } => {
    if ((t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0)
        return { top: true };
    let sym = t.getAliasSymbol() ?? t.getSymbol();
    if (sym) {
        let decl = ts.symbolDeclarations(sym)[0],
            file = decl ? basename(decl.getSourceFile().fileName) : '?',
            name = sym.name,
            qname =
                name && name !== '__type' ? name : checker.typeToString(t),
            display =
                name && name !== '__type' ? name : checker.typeToString(t);
        return { display, key: `${file}:${qname}`, top: false };
    }

    let s = checker.typeToString(t);
    return { display: s, key: s, top: false };
};

// Union-split reference list; `any`/`unknown` constituents surface the TOP marker.
const typeRef = (
    checker: ts.TypeChecker,
    type: ts.Type,
): ReadonlyArray<{ key: string; display: string }> => {
    let out: { key: string; display: string }[] = [];
    for (let t of constituents(type)) {
        let r = refOfType(checker, t);
        if (r.top) out.push({ display: TOP_DISPLAY, key: TOP_KEY });
        else out.push({ display: r.display, key: r.key });
    }

    return out;
};


export { ORIGIN_CAP, TOP_KEY, bottom, equals, isEmpty, join, originOf, originsOf, refOfType, render, single, subtract, top, type ExceptionOrigin, type ExceptionsValue, typeRef, widen, withOrigin };
