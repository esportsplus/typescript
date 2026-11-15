import { describe, expect, it } from "vitest";

import { analyzeFixture } from "./harness";

import type { Diagnostic } from "~/guard/kernel/types";


function messages(diags: ReadonlyArray<Diagnostic>): string[] {
    return diags.map((d) => d.message);
}

function toBoundary(diags: ReadonlyArray<Diagnostic>, fn: string): ReadonlyArray<Diagnostic> {
    return diags.filter((d) => d.message.includes(`path to \`${fn}\``));
}

describe("exceptions channel — boundaries and calls", () => {
    it("flags an uncaught call reaching a boundary", () => {
        let diags = analyzeFixture({
            "a.ts": `export function boundary(): void {
    inner();
}
function inner(): void {
    throw new TypeError('boom');
}
`,
        }, { report: "all" }),
            atBoundary = toBoundary(diags, "boundary");
        expect(atBoundary.length).toBe(1);
        expect(atBoundary[0]!.message).toContain("Call may throw TypeError");
        expect(atBoundary[0]!.message).toContain("from inner");
    });

    it("reports the throw itself in `all` mode but not in the boundary-gated modes", () => {
        let sources = {
            "a.ts": `export function producer(): void { throw new TypeError('x'); }
export function consumer(): void { producer(); }
`,
        },
            all = analyzeFixture(sources, { report: "all" });
        expect(messages(all).some((m) => m.startsWith("Throw may throw TypeError"))).toBe(true);
        expect(toBoundary(all, "consumer").length).toBe(1);

        for (let report of ["consumers", "cross-module"] as const) {
            let gated = analyzeFixture(sources, { report });
            expect(messages(gated).some((m) => m.startsWith("Throw may throw"))).toBe(false);
        }
    });

    it("`cross-module` silences a same-file call but flags a cross-file one", () => {
        let sameFile = {
            "a.ts": `export function producer(): void { throw new TypeError('x'); }
export function consumer(): void { producer(); }
`,
        };
        // producer is authored in consumer's own file — the file's own contract.
        expect(toBoundary(analyzeFixture(sameFile, { report: "cross-module" }), "consumer").length).toBe(0);

        let crossFile = {
            "a.ts": `import { producer } from "./producer";

export function consumer(): void { producer(); }
`,
            "producer.ts": `export function producer(): void { throw new TypeError('x'); }
`,
        };
        // producer is authored in another file — consumer is a foreign caller that must handle it.
        expect(toBoundary(analyzeFixture(crossFile, { report: "cross-module" }), "consumer").length).toBe(1);
    });

    it("`consumers` keys on the package, silencing a same-package cross-file call that `cross-module` flags", () => {
        let crossFile = {
            "a.ts": `import { producer } from "./producer";

export function consumer(): void { producer(); }
`,
            "producer.ts": `export function producer(): void { throw new TypeError('x'); }
`,
        };
        // Different file, same package (both resolve to the fixture's package root):
        // `consumers` treats it as first-party and stays silent; `cross-module` reports.
        expect(toBoundary(analyzeFixture(crossFile, { report: "consumers" }), "consumer").length).toBe(0);
        expect(toBoundary(analyzeFixture(crossFile, { report: "cross-module" }), "consumer").length).toBe(1);
    });
});

describe("exceptions channel — catch discharge", () => {
    it("a catch with no rethrow discharges the try set", () => {
        let diags = analyzeFixture({
            "a.ts": `export function b(): void {
    try { risky(); } catch (e) { console.log(e); }
}
function risky(): void { throw new TypeError('x'); }
`,
        }, { report: "all" });
        expect(toBoundary(diags, "b").length).toBe(0);
    });

    it("a positive instanceof rethrow leaks only the matched type", () => {
        let diags = analyzeFixture({
            "a.ts": `class AppError extends Error {}
export function b(): void {
    try { risky(); } catch (e) { if (e instanceof AppError) { throw e; } }
}
function risky(): void { throw new AppError(); }
`,
        }, { report: "all" }),
            atB = toBoundary(diags, "b");
        expect(atB.length).toBe(1);
        expect(atB[0]!.message).toContain("AppError");
    });

    it("a negated instanceof rethrow discharges the matched type", () => {
        let diags = analyzeFixture({
            "a.ts": `class AppError extends Error {}
export function b(): void {
    try { risky(); } catch (e) { if (!(e instanceof AppError)) { throw e; } }
}
function risky(): void { throw new AppError(); }
`,
        }, { report: "all" });
        expect(toBoundary(diags, "b").length).toBe(0);
    });

    it("a guarded early-exit before a bare rethrow discharges the peeled type", () => {
        let diags = analyzeFixture({
            "a.ts": `class AppError extends Error {}
export function b(): void {
    try { risky(); } catch (e) { if (e instanceof AppError) { return; } throw e; }
}
function risky(): void { throw new AppError(); }
`,
        }, { report: "all" });
        expect(toBoundary(diags, "b").length).toBe(0);
    });

    it("a finally is never a sink — its try body still escapes", () => {
        let diags = analyzeFixture({
            "a.ts": `export function b(): void {
    try { risky(); } finally { cleanup(); }
}
function risky(): void { throw new TypeError('x'); }
function cleanup(): void {}
`,
        }, { report: "all" }),
            atB = toBoundary(diags, "b");
        expect(atB.length).toBe(1);
        expect(atB[0]!.message).toContain("TypeError");
    });
});

describe("exceptions channel — @throws declarations", () => {
    it("flags an inferred escape wider than the declaration", () => {
        let diags = analyzeFixture({
            "a.ts": `/**
 * @throws {TypeError}
 */
export function b(): void {
    throw new RangeError('x');
}
`,
        }, { report: "all" }),
            under = diags.filter((d) => d.message.startsWith("Throws"));
        expect(under.length).toBe(1);
        expect(under[0]!.message).toBe("Throws RangeError but declares only TypeError");
    });

    it("does not flag when the declaration covers the inferred escape", () => {
        let diags = analyzeFixture({
            "a.ts": `/**
 * @throws {RangeError}
 */
export function b(): void {
    throw new RangeError('x');
}
`,
        }, { report: "all" });
        expect(diags.filter((d) => d.message.startsWith("Throws")).length).toBe(0);
    });
});

describe("exceptions channel — errorCause", () => {
    it("flags a rethrow of a new error that drops the caught cause", () => {
        let diags = analyzeFixture({
            "a.ts": `export function b(): void {
    try { risky(); } catch (e) { throw new Error('wrapped'); }
}
function risky(): void { throw new TypeError('x'); }
`,
        }, { report: "all" });
        expect(messages(diags).some((m) => m.includes("Rethrow drops the caught error"))).toBe(true);
    });

    it("does not flag a rethrow that passes `{ cause }`", () => {
        let diags = analyzeFixture({
            "a.ts": `export function b(): void {
    try { risky(); } catch (e) { throw new Error('wrapped', { cause: e }); }
}
function risky(): void { throw new TypeError('x'); }
`,
        }, { report: "all" });
        expect(messages(diags).some((m) => m.includes("Rethrow drops the caught error"))).toBe(false);
    });
});

describe("exceptions channel — built-in platform model", () => {
    it("models the base overlay JSON.parse as throwing SyntaxError", () => {
        let diags = analyzeFixture({
            "a.ts": `export function b(x: string): unknown {
    return JSON.parse(x);
}
`,
        }, { report: "all" }),
            atB = toBoundary(diags, "b");
        expect(atB.length).toBe(1);
        expect(atB[0]!.message).toContain("SyntaxError");
        expect(atB[0]!.message).toContain("from JSON.parse");
    });

    it("models the built-in node:fs readFileSync as throwing Error", () => {
        let diags = analyzeFixture({
            "a.ts": `import { readFileSync } from 'node:fs';
export function b(): string {
    return readFileSync('x', 'utf8');
}
`,
        }, { nodeTypes: true, report: "all" }),
            atB = toBoundary(diags, "b");
        expect(atB.length).toBe(1);
        expect(atB[0]!.message).toContain("Error");
        expect(atB[0]!.message).toContain("from readFileSync");
    });
});

describe("exceptions channel — unresolved and widening", () => {
    it("leaves an unresolved `any` callee effect-free", () => {
        let diags = analyzeFixture({
            "a.ts": `export function b(x: any): void {
    x.doThing();
}
`,
        }, { report: "all" });
        expect(toBoundary(diags, "b").length).toBe(0);
    });

    it("widens a callee that throws more than eight types to an unknown error", () => {
        let diags = analyzeFixture({
            "a.ts": `class E1 extends Error {} class E2 extends Error {} class E3 extends Error {}
class E4 extends Error {} class E5 extends Error {} class E6 extends Error {}
class E7 extends Error {} class E8 extends Error {} class E9 extends Error {}
function nine(n: number): void {
    if (n === 1) throw new E1(); if (n === 2) throw new E2(); if (n === 3) throw new E3();
    if (n === 4) throw new E4(); if (n === 5) throw new E5(); if (n === 6) throw new E6();
    if (n === 7) throw new E7(); if (n === 8) throw new E8(); if (n === 9) throw new E9();
}
export function caller(): void { nine(1); }
`,
        }, { report: "all" }),
            atCaller = toBoundary(diags, "caller");
        expect(atCaller.length).toBe(1);
        expect(atCaller[0]!.message).toContain("an unknown error");
    });
});

describe("exceptions channel — callback arguments", () => {
    it("propagates a callback's throw to transitive callers regardless of declaration order", () => {
        let cb = `function cb(): void { throw new TypeError('boom'); }
`,
            head = `function run(fn: () => void): void { fn(); }
export function outer(): void { caller(); }
function caller(): void { run(cb); }
`,
            after = toBoundary(analyzeFixture({ "a.ts": head + cb }, { report: "all" }), "outer"),
            before = toBoundary(analyzeFixture({ "a.ts": cb + head }, { report: "all" }), "outer");
        expect(messages(before)).toEqual(["Call may throw TypeError (from caller) with no catch on the path to `outer`"]);
        expect(messages(after)).toEqual(messages(before));
    });
});
