import { describe, expect, it } from "vitest";

import { analyzeFixture } from '../harness';
import fs from 'node:fs';
import path from 'node:path';
import type { Diagnostic } from "~/guard/kernel/types";


let fixtureDir = path.join(import.meta.dirname, 'fixtures');

let sources = Object.fromEntries(
    fs.readdirSync(fixtureDir)
        .filter((file) => file.endsWith('.ts'))
        .map((file) => [file, fs.readFileSync(path.join(fixtureDir, file), 'utf8')])
);


function inFile(diags: ReadonlyArray<Diagnostic>, file: string): ReadonlyArray<Diagnostic> {
    return diags.filter((diagnostic) => diagnostic.location.fileName.replace(/\\/g, '/').endsWith(`/${file}`));
}


let analyzed: ReadonlyArray<Diagnostic> | undefined;


function runAsync(): ReadonlyArray<Diagnostic> {
    analyzed ??= analyzeFixture(sources, {
        channels: {
            async: { enabled: true },
            exceptions: { enabled: false }
        },
        nodeTypes: true
    }).filter((diagnostic) => diagnostic.channel === 'async');

    return analyzed;
}

// Apply a fix's edits (back to front) to the fixture text it was authored against.
function applyFix(file: string, diagnostic: Diagnostic): string {
    let text = sources[file]!,
        edits = [...diagnostic.fixes![0]!.edits].sort((a, b) => b.pos - a.pos);

    for (let edit of edits) {
        text = text.slice(0, edit.pos) + edit.newText + text.slice(edit.end);
    }

    return text;
}

// 1-based line of the first fixture line containing `needle`.
function lineOf(file: string, needle: string): number {
    return sources[file]!.split('\n').findIndex((line) => line.includes(needle)) + 1;
}

function messages(diags: ReadonlyArray<Diagnostic>): string[] {
    return diags.map((d) => d.message);
}

function fanOutOf(): ReadonlyArray<Diagnostic> {
    return inFile(runAsync(), "fanout.ts").filter((d) => d.message.startsWith("unbounded fan-out"));
}

describe("async channel — A1 bounded fan-out", () => {
    it("does not flag a statically-sized array literal but flags dynamic map aggregations", () => {
        // boundedOk's literal is statically sized (fine); dynamicBad and pooledOk are
        // both dynamically-sized `.map` inputs, so both flag.
        const diags = fanOutOf();
        expect(diags.length).toBe(2);
        expect(diags.every((d) => d.message.includes("unbounded fan-out"))).toBe(true);
        expect(diags.every((d) => d.message.includes("Promise.all"))).toBe(true);
    });
});

describe("async channel — A2 promise ownership", () => {
    function ownership(): ReadonlyArray<Diagnostic> {
        return inFile(runAsync(), "ownership.ts");
    }

    it("flags an orphan in statement position", () => {
        const diags = ownership();
        const orphans = diags.filter((d) => d.message.includes("syncUsers"));
        expect(orphans.some((d) => d.message.includes("neither awaited nor voided"))).toBe(true);
    });

    it("does not flag awaited, voided, returned, or rejection-handled promises", () => {
        const diags = ownership();
        const lines = new Set(diags.map((d) => d.location.line));
        // droppedStatement + danglingThen are the only orphans; everything else clean.
        expect(diags.length).toBe(2);
        expect(messages(diags).every((m) => m.includes("syncUsers"))).toBe(true);
        // No diagnostic for the non-promise call.
        expect(lines.size).toBe(2);
    });

    it("flags a dangling .then with no rejection handler but not a .catch chain", () => {
        const diags = ownership();
        // Exactly two orphans: droppedStatement and danglingThen.
        expect(diags.length).toBe(2);
    });

    it("offers a `void` quick-fix on an orphan", () => {
        const orphan = ownership().find((d) => d.message.includes("syncUsers"));
        const fix = orphan?.fixes?.find((f) => f.title.includes("void"));
        expect(fix).toBeDefined();
        expect(fix!.edits[0]!.newText).toBe("void ");
    });

    it("flags an orphan whose return is ignored across a call boundary", () => {
        const diags = inFile(runAsync(), "cross_b.ts");
        expect(diags.length).toBe(1);
        expect(diags[0]!.message).toContain("remoteSync");
        expect(diags[0]!.message).toContain("neither awaited nor voided");
    });
});

describe("async channel — A3 cancellation", () => {
    function cancellation(): ReadonlyArray<Diagnostic> {
        return inFile(runAsync(), "cancellation.ts");
    }

    it("flags dropped signals: overlay-cancellable and app-wrapper inheritance", () => {
        // drops + destructuredDrops (fetch) + wrapperDrops (an app fn that itself
        // takes a signal); forwards/destructuredForwards/wrapperForwards pass it.
        // neverHadSignal holds none, so its bare fetch is a no-timeout finding instead.
        const diags = cancellation();
        expect(diags.filter((d) => d.message.includes("cannot be cancelled")).length).toBe(3);
        expect(diags.filter((d) => d.message.includes("no timeout")).map((d) => d.location.line)).toEqual([13]);
    });

    it("offers a forward-signal quick-fix for overlay-cancellable calls only", () => {
        const withFix = cancellation().filter((d) => d.fixes?.some((f) => f.title.includes("Forward the AbortSignal")));
        // The two fetch drops get a `{ signal }` fix; the app-wrapper drop does not.
        expect(withFix.length).toBe(2);
        expect(withFix[0]!.fixes!.find((f) => f.title.includes("Forward"))!.edits[0]!.newText).toContain("signal");
    });
});

describe("async channel — A4 timeouts", () => {
    function timeouts(): ReadonlyArray<Diagnostic> {
        return runAsync().filter((d) => d.message.includes("no timeout or AbortSignal"));
    }

    it("flags awaited and executor-started network leaves with no deadline in reach", () => {
        let diags = inFile(timeouts(), "timeout.ts");

        expect(diags.map((d) => [d.location.line, d.message.slice(0, d.message.indexOf(" — "))])).toEqual([
            [lineOf("timeout.ts", "return await fetch('/x');"), "`fetch()` is awaited with no timeout or AbortSignal"],
            [lineOf("timeout.ts", "{ method: 'POST' });"), "`fetch()` is awaited with no timeout or AbortSignal"],
            [lineOf("timeout.ts", "https.get(url, (res)"), "`get()` runs in a promise executor with no timeout or AbortSignal"],
            [lineOf("timeout.ts", "net.connect(port)"), "`connect()` runs in a promise executor with no timeout or AbortSignal"],
            [lineOf("timeout.ts", "let ws = new WebSocket(url);"), "`WebSocket()` runs in a promise executor with no timeout or AbortSignal"]
        ]);
    });

    it("stays silent where a deadline, a caller's signal, or an unmodeled callee is in play", () => {
        // timeoutSignal, controllerSignal, heldForwards, receivesOptions(Bag), passedInit,
        // spreadInit, passedRequest, returnedUnawaited, raced, closureInHolder, the bounded
        // executors, outsideExecutor and thirdPartyConnect all sit below the findings.
        let silent = lineOf("timeout.ts", "--- silent ---");

        expect(inFile(timeouts(), "timeout.ts").every((d) => d.location.line < silent)).toBe(true);
        expect(inFile(timeouts(), "loop.ts")).toEqual([]);
    });

    it("leaves a held-but-dropped signal to the dropped-signal check", () => {
        let line = lineOf("timeout.ts", "fetch('/held')"),
            diags = inFile(runAsync(), "timeout.ts").filter((d) => d.location.line === line);

        expect(diags.length).toBe(1);
        expect(diags[0]!.message).toContain("without the AbortSignal this function holds");
    });

    it("offers an `AbortSignal.timeout` fix only where the options bag position is known", () => {
        let [bare, literal, ...executors] = inFile(timeouts(), "timeout.ts");

        expect(applyFix("timeout.ts", bare!)).toContain("await fetch('/x', { signal: AbortSignal.timeout(30_000) });");
        expect(applyFix("timeout.ts", literal!)).toContain("await fetch('/x', { signal: AbortSignal.timeout(30_000), method: 'POST' });");
        expect(executors.every((d) => d.fixes === undefined)).toBe(true);
    });
});

describe("async channel — A5 uninterruptible loops", () => {
    function loops(): ReadonlyArray<Diagnostic> {
        return inFile(runAsync(), "loop.ts").filter((d) => d.message.includes("loop awaits without checking"));
    }

    it("flags awaiting loops that never observe the held signal, outermost only", () => {
        expect(loops().map((d) => [d.location.line, d.message.slice(0, d.message.indexOf(" loop"))])).toEqual([
            [lineOf("loop.ts", "for (let item of items) {"), "`for…of`"],
            [lineOf("loop.ts", "while (n < 10) {"), "`while`"],
            [lineOf("loop.ts", "for await (let value of source) {"), "`for await…of`"],
            [lineOf("loop.ts", "for (let row of rows) {"), "`for…of`"]
        ]);
    });

    it("underlines the loop header, not its body", () => {
        let first = loops()[0]!;

        expect(sources["loop.ts"]!.slice(first.location.pos, first.location.end)).toBe("for (let item of items)");
    });

    it("stays silent on checked, forwarding, signal-free, await-free and already-reported loops", () => {
        let silent = lineOf("loop.ts", "--- silent ---"),
            dropped = inFile(runAsync(), "loop.ts").filter((d) => d.location.line > silent);

        expect(loops().every((d) => d.location.line < silent)).toBe(true);
        // droppedInLoop: the dropped-signal finding inside the loop stands alone.
        expect(dropped.length).toBe(1);
        expect(dropped[0]!.message).toContain("`work()` is awaited without the AbortSignal");
    });

    it("offers a `throwIfAborted` check at the top of the body", () => {
        let [drain, , stream] = loops();

        expect(applyFix("loop.ts", drain!).replace(/\r\n/g, "\n")).toContain("for (let item of items) {\n        signal.throwIfAborted();\n        await step(item);");
        expect(applyFix("loop.ts", stream!).replace(/\r\n/g, "\n")).toContain("signal?.throwIfAborted();\n        void value;");
    });
});
