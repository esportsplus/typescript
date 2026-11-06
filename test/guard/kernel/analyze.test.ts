import { describe, expect, it } from "vitest";

import { analyzeFixture } from "../harness";
import { analyzeProgram } from "~/guard/kernel/analyze";
import { buildProgram } from "~/guard/kernel/program";
import { configFromObject } from "~/guard/kernel/config";
import { createFixtureDir } from "../../cli/fixtures";

import fs from "node:fs";
import path from "node:path";

describe("analyze — silent peer channels", () => {
    it("runs an off dependency's transfer for its summaries but discards its diagnostics", () => {
        const sources = {
            "index.ts": [
                "export function boom() {",
                "    throw new Error('x');",
                "}",
                "export function leaks() {",
                "    const h = setInterval(() => {}, 1000);",
                "    boom();",
                "    clearInterval(h);",
                "}",
            ].join("\n"),
        };

        // resources is enabled and `dependsOn` exceptions; exceptions itself is
        // OFF. B6: exceptions still runs (so its throw summaries exist and resources
        // sees `boom` throw past the release), but its own diagnostics are dropped.
        const diags = analyzeFixture(sources, {
            channels: {
                exceptions: { enabled: false },
                resources: { enabled: true },
            },
        });

        expect(diags.some((d) => d.channel === "exceptions")).toBe(false);
        expect(diags.some((d) => d.channel === "resources" && /leak/.test(d.message))).toBe(true);
    });

    it("analyzes nothing when every channel is off", () => {
        const diags = analyzeFixture(
            { "index.ts": "export function b(x: string): unknown { return JSON.parse(x); }\n" },
            { channels: { exceptions: { enabled: false } } },
        );

        expect(diags).toHaveLength(0);
    });

    it("runs a channel whose dependency is absent from the config without that peer", () => {
        const dir = createFixtureDir(".fixture-guard-");

        try {
            fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify({
                compilerOptions: { lib: ["esnext", "dom"], module: "esnext", moduleResolution: "bundler", noEmit: true, strict: true, target: "esnext" },
                include: ["src"],
            }));
            fs.mkdirSync(path.join(dir, "src"));
            fs.writeFileSync(path.join(dir, "src", "index.ts"), "export function leaks() {\n    const h = setInterval(() => {}, 1000);\n    return h === undefined;\n}\n");

            const built = buildProgram(path.join(dir, "tsconfig.json"));

            try {
                const config = configFromObject({ resources: { severity: "error" } }, dir);
                const diags = analyzeProgram(built.program, built.checker, {
                    ...config,
                    channels: { resources: config.channels["resources"]! },
                }).diagnostics;

                expect(diags.some((d) => d.channel === "exceptions")).toBe(false);
                expect(diags.some((d) => d.channel === "resources" && /leak/.test(d.message))).toBe(true);
            }
            finally {
                built.dispose();
            }
        }
        finally {
            fs.rmSync(dir, { force: true, recursive: true });
        }
    });
});
