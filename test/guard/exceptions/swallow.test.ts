import { describe, expect, it } from "vitest";

import { analyzeFixture } from "./harness";

import type { Diagnostic } from "~/guard/kernel/types";

const RISKY = `async function load(): Promise<string> { throw new TypeError('x'); }
async function safe(): Promise<string> { return 'ok'; }
function report(error: unknown): void { void error; }
`;

function swallows(source: string): ReadonlyArray<Diagnostic> {
    return analyzeFixture({ "a.ts": RISKY + source }).filter((d) =>
        /swallows|only logs|turns .* into/.test(d.message),
    );
}

describe("exceptions channel — swallowed catch", () => {
    it("flags an empty catch around JSON.parse", () => {
        const diags = swallows(`export function f(x: string): void {
    try { JSON.parse(x); } catch {}
}
`);
        expect(diags.length).toBe(1);
        expect(diags[0]!.message).toBe(
            "Empty catch swallows SyntaxError — handle or rethrow it, or name the error `_…` to ignore it on purpose",
        );
        expect(diags[0]!.related[0]!.message).toBe("may throw SyntaxError (from JSON.parse)");
        expect(diags[0]!.location.end - diags[0]!.location.pos).toBe("catch".length);
    });

    it("flags an empty catch with a binding around a throwing app call", () => {
        const diags = swallows(`function risky(): void { throw new RangeError('x'); }
export function f(): void {
    try { risky(); } catch (e) {}
}
`);
        expect(diags.map((d) => d.message.split(" — ")[0])).toEqual(["Empty catch swallows RangeError"]);
    });

    it("flags a catch whose only effect is logging, and offers a rethrow", () => {
        const source = `export function f(x: string): void {
    try {
        JSON.parse(x);
    }
    catch (error) {
        console.error('parse failed', error);
    }
}
`;
        const diags = swallows(source);
        expect(diags.length).toBe(1);
        expect(diags[0]!.message).toContain("Catch only logs SyntaxError and drops it");
        const edit = diags[0]!.fixes![0]!.edits[0]!;
        const text = RISKY + source;
        expect(text.slice(0, edit.pos) + edit.newText + text.slice(edit.end)).toContain(
            "console.error('parse failed', error);\n        throw error;\n    }",
        );
    });

    it("treats a logger method call as logging", () => {
        const diags = swallows(`declare const logger: { warn(...args: unknown[]): void };
export function f(x: string): void {
    try { JSON.parse(x); } catch (e) { logger.warn(e); }
}
`);
        expect(diags.map((d) => d.message.split(" — ")[0])).toEqual(["Catch only logs SyntaxError and drops it"]);
    });

    it("flags a catch that converts the failure into an empty value", () => {
        const values = ["undefined", "null", "false", "''", "[]", "{}"];
        for (const value of values) {
            const diags = swallows(`export function f(x: string): unknown {
    try { return JSON.parse(x); } catch { return ${value}; }
}
`);
            expect(diags.map((d) => d.message.split(" — ")[0])).toEqual([
                `Catch turns SyntaxError into \`${value}\``,
            ]);
        }
    });

    it("flags a bare return and a log before the empty return", () => {
        const diags = swallows(`export function f(x: string): void {
    try { JSON.parse(x); } catch { return; }
}
export function g(x: string): unknown {
    try { return JSON.parse(x); } catch (e) { console.warn(e); return null; }
}
`);
        expect(diags.map((d) => d.message.split(" — ")[0])).toEqual([
            "Catch turns SyntaxError into `undefined`",
            "Catch turns SyntaxError into `null`",
        ]);
    });

    it("does not accept a comment as the opt-out", () => {
        const diags = swallows(`export function f(x: string): void {
    try { JSON.parse(x); } catch {
        // malformed input is ignored
    }
}
`);
        expect(diags.length).toBe(1);
    });
});

describe("exceptions channel — handled catch stays silent", () => {
    const silent: Record<string, string> = {
        "a bare rethrow": `try { JSON.parse(x); } catch (e) { console.error(e); throw e; }`,
        "a call to a non-logger": `try { JSON.parse(x); } catch (e) { report(e); }`,
        "a narrowing rethrow": `try { JSON.parse(x); } catch (e) { if (!(e instanceof SyntaxError)) { throw e; } }`,
        "a nested catch that handles the throw": `try { try { JSON.parse(x); } catch (e) { report(e); } } catch {}`,
        "a non-empty fallback": `try { JSON.parse(x); } catch { return 'fallback'; }`,
        "a Result value": `try { return { ok: true, value: JSON.parse(x) }; } catch (e) { return { error: e, ok: false }; }`,
        "a returned error": `try { return JSON.parse(x); } catch (e) { return e; }`,
        "a try that cannot throw": `try { x.trim(); } catch {}`,
        "a wrap with cause": `try { JSON.parse(x); } catch (e) { throw new Error('bad', { cause: e }); }`,
        "an assignment to an outer variable": `try { JSON.parse(x); } catch (e) { last = e; }`,
        "an underscore binding": `try { JSON.parse(x); } catch (_) {}`,
        "an underscore-prefixed binding": `try { return JSON.parse(x); } catch (_ignored) { return null; }`,
    };
    for (const [name, body] of Object.entries(silent)) {
        it(name, () => {
            const diags = swallows(`let last: unknown;
export function f(x: string): unknown {
    ${body}
    return last;
}
`);
            expect(diags).toEqual([]);
        });
    }
});

describe("exceptions channel — swallowed promise rejection", () => {
    it("flags `.catch(() => {})` on a call that can reject", () => {
        const diags = swallows(`export async function f(): Promise<void> {
    await load().catch(() => {});
}
`);
        expect(diags.length).toBe(1);
        expect(diags[0]!.message).toBe(
            "Empty rejection handler swallows TypeError — handle or rethrow it, or name the error `_…` to ignore it on purpose",
        );
        expect(diags[0]!.related[0]!.message).toBe("may throw TypeError (from load)");
    });

    it("flags `.catch(noop)`", () => {
        const diags = swallows(`function noop(): void {}
export function f(): void {
    void load().catch(noop);
}
`);
        expect(diags.map((d) => d.message.split(" — ")[0])).toEqual(["Empty rejection handler swallows TypeError"]);
    });

    it("flags an empty rejection handler passed to `.then`", () => {
        const diags = swallows(`export function f(): void {
    void load().then((v) => report(v), () => {});
}
`);
        expect(diags.map((d) => d.message.split(" — ")[0])).toEqual(["Empty rejection handler swallows TypeError"]);
    });

    it("flags logging-only and empty-value handlers, and throws from earlier links", () => {
        const diags = swallows(`function parse(text: string): unknown { return JSON.parse(text); }
export function f(): void {
    void load().catch((e) => console.error(e));
    void load().catch(console.error);
    void safe().then(parse).catch(() => undefined);
}
`);
        expect(diags.map((d) => d.message.split(" — ")[0])).toEqual([
            "Rejection handler only logs TypeError and drops it",
            "Rejection handler only logs TypeError and drops it",
            "Rejection handler turns SyntaxError into `undefined`",
        ]);
    });

    it("stays silent for handled, intentional, or non-rejecting chains", () => {
        const diags = swallows(`export function f(): void {
    void load().catch((e) => report(e));
    void load().catch((_ignored) => {});
    void safe().catch(() => {});
    void load().catch(report).catch(() => {});
    void load().then((v) => report(v));
}
`);
        expect(diags).toEqual([]);
    });
});
