import { afterEach, describe, expect, it, vi } from "vitest";
import { API } from "typescript/sync";

import fs from "node:fs";
import path from "node:path";

import { AnalyzeWorkspace } from "~/lsp/workspace";
import { createFixtureDir } from "../cli/fixtures";


const TSCONFIG = {
    compilerOptions: { lib: ["esnext"], module: "esnext", moduleResolution: "bundler", noEmit: true, skipLibCheck: true, strict: true, target: "esnext", types: [] as string[] },
    include: ["src"],
};

let dir: string | undefined,
    workspace: AnalyzeWorkspace | undefined;

afterEach(() => {
    workspace?.dispose();
    workspace = undefined;

    if (dir) {
        fs.rmSync(dir, { force: true, recursive: true });
        dir = undefined;
    }
});

function project(guard: Record<string, unknown>): string {
    dir = createFixtureDir(".fixture-ws-");
    fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify({ ...TSCONFIG, "tsc-guard": guard }));
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "a.ts"), "export function b(): void {}\n");

    return path.join(dir, "tsconfig.json");
}

describe("lsp workspace — config error surfacing", () => {
    it("keeps config undefined and records configError on an unknown root key", () => {
        workspace = new AnalyzeWorkspace(project({ channels: { exceptions: {} } }));

        expect(workspace.config).toBeUndefined();
        expect(workspace.configError).toMatch(/unknown channel "channels"/);
    });

    it("loads a clean config with no configError", () => {
        workspace = new AnalyzeWorkspace(project({ exceptions: { severity: "error" } }));

        expect(workspace.config).toBeDefined();
        expect(workspace.configError).toBeUndefined();
        expect(workspace.config!.channels["exceptions"]!.severity).toBe("error");
    });
});

describe("lsp workspace — process lifetime", () => {
    // The sync API's methods are prototype getters, so the spies wrap the getters
    it("closes the native API when the first snapshot fails", () => {
        let closed: API[] = [],
            created: API[] = [],
            descriptor = Object.getOwnPropertyDescriptor(API.prototype, "close")!,
            methods = API.prototype as unknown as { close: unknown; createSnapshot: unknown };

        vi.spyOn(methods, "close", "get").mockImplementation(function (this: API) {
            let close = descriptor.get!.call(this) as () => void;

            return () => {
                closed.push(this);
                close();
            };
        });
        vi.spyOn(methods, "createSnapshot", "get").mockImplementationOnce(function (this: API) {
            created.push(this);

            return () => {
                throw new Error("@esportsplus/typescript: snapshot failed");
            };
        });

        try {
            expect(() => new AnalyzeWorkspace(project({}))).toThrow("snapshot failed");
            expect(created).toHaveLength(1);
            expect(closed).toContain(created[0]);
        }
        finally {
            vi.restoreAllMocks();
        }
    });
});
