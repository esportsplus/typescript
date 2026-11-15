import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileURLToPath, pathToFileURL } from "node:url";

import fs from "node:fs";
import path from "node:path";

import { createServer } from "~/lsp/server";
import { AnalyzeWorkspace } from "~/lsp/workspace";
import { createFixtureDir } from "../cli/fixtures";

import type { Connection } from "vscode-languageserver/node";


type Handler = (...args: unknown[]) => unknown;


let dir: string,
    error: ReturnType<typeof vi.fn>,
    handlers: Record<string, Handler>;


// Records every handler the server registers, so a test can drive the protocol directly
function connect(): Connection {
    return new Proxy({}, {
        get: (_, name: string) => {
            if (name === "console") {
                return { error, info: vi.fn(), log: vi.fn(), warn: vi.fn() };
            }

            if (name.startsWith("on")) {
                return (handler: Handler) => {
                    handlers[name] = handler;

                    return { dispose: () => undefined };
                };
            }

            return vi.fn();
        },
    }) as Connection;
}

function start(): void {
    createServer(connect());
    handlers["onInitialize"]!({ capabilities: {}, processId: null, rootUri: pathToFileURL(dir).toString(), workspaceFolders: null });
}


beforeEach(() => {
    dir = createFixtureDir(".fixture-server-");
    error = vi.fn();
    handlers = {};
    fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify({
        compilerOptions: { noEmit: true, skipLibCheck: true, types: [] },
        include: ["src"],
        "tsc-guard": { exceptions: { severity: "error" } },
    }));
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "a.ts"), "export function b(): void {}\n");
    vi.useFakeTimers({ toFake: ["clearTimeout", "setTimeout"] });
});

afterEach(() => {
    handlers["onShutdown"]?.();
    vi.useRealTimers();
    vi.restoreAllMocks();
    fs.rmSync(dir, { force: true, recursive: true });
});


describe("lsp server — analysis runs", () => {
    it("logs a failed refresh or analysis and keeps the changed files for the next run", () => {
        let uri = pathToFileURL(path.join(dir, "src", "a.ts")).toString(),
            refresh = vi.spyOn(AnalyzeWorkspace.prototype, "refresh")
                .mockImplementationOnce(() => {
                    throw new Error("@esportsplus/typescript: refresh failed");
                })
                .mockImplementation(() => undefined),
            analyze = vi.spyOn(AnalyzeWorkspace.prototype, "analyze")
                .mockImplementationOnce(() => {
                    throw new Error("@esportsplus/typescript: analyze failed");
                })
                .mockReturnValue(undefined);

        start();
        handlers["onDidOpenTextDocument"]!({ textDocument: { languageId: "typescript", text: "", uri, version: 1 } });
        vi.advanceTimersByTime(300);
        handlers["onInitialized"]!({});
        vi.advanceTimersByTime(300);
        handlers["onInitialized"]!({});
        vi.advanceTimersByTime(300);

        expect(refresh.mock.calls).toEqual([[[fileURLToPath(uri)]], [[fileURLToPath(uri)]], [[fileURLToPath(uri)]]]);
        expect(analyze).toHaveBeenCalledTimes(2);
        expect(error.mock.calls.map(([message]: unknown[]) => message)).toEqual([
            expect.stringContaining("refresh failed"),
            expect.stringContaining("analyze failed"),
        ]);
    });
});

describe("lsp server — process lifetime", () => {
    it("disposes the workspace once and cancels the pending run on exit", () => {
        let analyze = vi.spyOn(AnalyzeWorkspace.prototype, "analyze"),
            dispose = vi.spyOn(AnalyzeWorkspace.prototype, "dispose");

        start();
        handlers["onInitialized"]!({});
        handlers["onExit"]!();
        handlers["onShutdown"]!();
        vi.advanceTimersByTime(300);

        expect(dispose).toHaveBeenCalledTimes(1);
        expect(analyze).not.toHaveBeenCalled();
    });
});
