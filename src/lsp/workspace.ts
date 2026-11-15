import * as NodePath from 'node:path';

import * as ts from '../guard/adapter';

import checker from '../guard/checker';
import { analyzeProgram } from '../guard/kernel/analyze';
import { createThrowIndex, disposeThrowIndex } from '../guard/exceptions/derive';
import { loadConfigFromTsconfig } from '../guard/kernel/config';

import type { AnalyzeResult } from '../guard/kernel/analyze';
import type { ThrowIndex } from '../guard/exceptions/derive';
import type { AnalyzeConfig } from '../guard/kernel/types';


type Snapshot = ReturnType<ts.API['createSnapshot']>;


// Owns one long-lived native compiler session for a project and re-runs analyze's
// whole-project analysis against its incrementally-updated program. The API/snapshot
// are live IPC handles; call dispose() when the server shuts the project down.
class AnalyzeWorkspace {
    private api: ts.API;
    readonly configPath: string;
    private snapshot: Snapshot | undefined;
    // Long-lived across saves: the cross-module `.js` scan cache (parsed files +
    // per-export summaries), so incremental re-analysis does not re-read deps.
    private throwIndex: ThrowIndex = createThrowIndex();

    // The parsed `tsc-guard` config, or undefined when the tsconfig opts out of
    // analyze. A configless workspace stays inert — analyze() yields nothing.
    config: AnalyzeConfig | undefined;

    // A rejected/legacy config key: the message the server surfaces as a
    // tsconfig.json diagnostic. Undefined once the config loads cleanly.
    configError: string | undefined;

    constructor(tsconfigPath: string) {
        this.configPath = NodePath.resolve(tsconfigPath);
        this.loadConfig();
        // Open the project once — opens are ref-counted and persist across snapshots,
        // so later refreshes only report the files that changed.
        this.api = new ts.API({ cwd: NodePath.dirname(this.configPath) });

        try {
            this.snapshot = this.api.createSnapshot({ openProjects: [this.configPath] });
        }
        catch (error) {
            this.api.close();

            throw error;
        }
    }

    private loadConfig(): void {
        try {
            this.config = loadConfigFromTsconfig(this.configPath);
            this.configError = undefined;
        }
        catch (error) {
            this.config = undefined;
            this.configError = error instanceof Error ? error.message : String(error);
        }
    }

    // Re-read the `tsc-guard` config after the tsconfig itself changes on disk.
    reloadConfig(): void {
        this.loadConfig();
    }

    // Advance to a fresh snapshot reflecting on-disk edits. `changed` names the
    // saved files; an empty list invalidates everything (e.g. a watched-file batch).
    refresh(changed: ReadonlyArray<string>): void {
        let previous = this.snapshot,
            changes = changed.length === 0
                    ? { fileNotifications: { invalidateAll: true } }
                    : { fileNotifications: { changed: changed.map((fileName) => NodePath.resolve(fileName)) } };

        this.snapshot = previous && !previous.isDisposed()
            ? previous.update({ ...changes, openProjects: [this.configPath] })
            : this.api.createSnapshot({ ...changes, openProjects: [this.configPath] });

        if (previous && previous !== this.snapshot && !previous.isDisposed()) {
            previous.dispose();
        }
    }

    analyze(): AnalyzeResult | undefined {
        if (!this.config || !this.snapshot) {
            return undefined;
        }

        let project = this.snapshot.getConfiguredProject(this.configPath);

        if (!project) {
            return undefined;
        }

        checker.attach(this.api, project);

        return analyzeProgram(project.program, project.checker, this.config, this.throwIndex);
    }

    dispose(): void {
        disposeThrowIndex(this.throwIndex);

        if (this.snapshot && !this.snapshot.isDisposed()) {
            this.snapshot.dispose();
        }

        this.api.close();
    }
}


export { AnalyzeWorkspace };
