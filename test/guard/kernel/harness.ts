import fs from "node:fs";
import path from "node:path";

import { buildCallGraph } from "~/guard/kernel/graph";
import { buildProgram } from "~/guard/kernel/program";
import { createFixtureDir } from "../../cli/fixtures";
import { loadOverlays } from "~/guard/overlay/load";

import type { Analysis, CallGraph } from "~/guard/kernel/types";


const TSCONFIG = {
    compilerOptions: {
        allowJs: true,
        lib: ["esnext"],
        module: "esnext",
        moduleResolution: "bundler",
        noEmit: true,
        skipLibCheck: true,
        strict: true,
        target: "esnext",
        types: [],
    },
    include: ["src", "node_modules"],
};


interface BuildOptions {
    // Extra files written verbatim relative to the fixture root (e.g. a
    // `node_modules/dep/index.js` dependency body), for exclusion tests.
    readonly files?: Record<string, string>;
}

export interface BuiltAnalysis {
    readonly analysis: Analysis;
    readonly graph: CallGraph;
    dispose(): void;
}


// Build a full kernel Analysis (program + checker + graph + overlays) from inline
// sources so graph and fixpoint units can drive the real pipeline. `sources` are
// written under `src/`; whole-project analysis makes every reached function a
// boundary.
export const buildAnalysis = (
    sources: Record<string, string>,
    opts: BuildOptions = {},
): BuiltAnalysis => {
    let dir = createFixtureDir(".fixture-kernel-"),
        disposed = false;
    fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify(TSCONFIG));
    for (let [rel, text] of Object.entries(sources)) {
        let target = path.join(dir, "src", rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, text);
    }

    for (let [rel, text] of Object.entries(opts.files ?? {})) {
        let target = path.join(dir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, text);
    }

    let built = buildProgram(path.join(dir, "tsconfig.json")),
        overlays = loadOverlays(),
        graph = buildCallGraph(built.program, built.checker, overlays),
        analysis: Analysis = {
            checker: built.checker,
            graph,
        };

    return {
        analysis,
        dispose() {
            if (disposed) {
                return;
            }

            disposed = true;
            built.dispose();
            fs.rmSync(dir, { force: true, recursive: true });
        },
        graph,
    };
};

export const reachedNames = (graph: CallGraph): Set<string> => {
    return new Set(graph.reachedFunctions().map((f) => f.name));
};
