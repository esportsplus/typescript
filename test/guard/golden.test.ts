import { describe, expect, it } from 'vitest';

import { analyzeProgram } from '~/guard/kernel/analyze';
import { buildProgram } from '~/guard/kernel/program';
import { loadConfigFromTsconfig } from '~/guard/kernel/config';

import crypto from 'node:crypto';
import cp from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import url from 'node:url';

import type { Diagnostic, SourceLocation } from '~/guard/kernel/types';


type Analyzer = {
    analyzeProgram: typeof analyzeProgram;
    loadConfigFromTsconfig: typeof loadConfigFromTsconfig;
};

type Recording = {
    findings: unknown[];
    fingerprint: string;
};


// Commit the `self` project is frozen at: analyzing the live tree would change its findings with every
// edit to this repository (this test included), so it analyzes the base commit's sources instead
const BASE = '79643b2f80d7bcd37cd03a1dc82fee7eb7b9520d';

const DIRECTORY = path.join(import.meta.dirname, 'golden');

// Real projects on the development machine whose findings are pinned; absent ones are skipped
const PROJECTS: Record<string, () => string | undefined> = {
    reactivity: () => existing('G:/reactivity/tsconfig.json'),
    routing: () => existing('G:/routing/tsconfig.json'),
    self: () => frozen(),
    template: () => existing('G:/template/tsconfig.json')
};

// `GOLDEN_RECORD=1` records with this tree's analyzer; `GOLDEN_RECORD=<build directory>` with a built
// one, so a project whose sources moved on is re-recorded by the baseline rather than the code under test
const RECORD = process.env.GOLDEN_RECORD;

// Stands for this checkout in a recorded path
const REPO = '<repo>/';

const ROOT = path.resolve(import.meta.dirname, '..', '..');


async function analyzer(): Promise<Analyzer> {
    if (RECORD === undefined || RECORD === '1') {
        return { analyzeProgram, loadConfigFromTsconfig };
    }

    let build = url.pathToFileURL(path.resolve(RECORD)).href,
        [analyze, config] = await Promise.all([
            import(`${build}/guard/kernel/analyze.js`) as Promise<Pick<Analyzer, 'analyzeProgram'>>,
            import(`${build}/guard/kernel/config.js`) as Promise<Pick<Analyzer, 'loadConfigFromTsconfig'>>
        ]);

    return { analyzeProgram: analyze.analyzeProgram, loadConfigFromTsconfig: config.loadConfigFromTsconfig };
}

function existing(tsconfig: string): string | undefined {
    return fs.existsSync(tsconfig) ? tsconfig : undefined;
}

// Content hash of every in-project file the program holds, so a recording is only compared against
// the sources it was taken from, wherever they are checked out
function fingerprint(names: readonly string[], root: string): string {
    let hash = crypto.createHash('sha256'),
        files = names.map((name) => relative(name, root)).filter((name) => !`/${name}`.includes('/node_modules/')).sort();

    for (let i = 0, n = files.length; i < n; i++) {
        hash.update(files[i]);
        hash.update('\0');
        hash.update(fs.readFileSync(path.resolve(root, files[i].replace(REPO, `${ROOT}/`))));
        hash.update('\0');
    }

    return hash.digest('hex');
}

function frozen(): string | undefined {
    let dir = path.join(os.tmpdir(), `esportsplus-typescript-golden-${BASE.slice(0, 7)}-lf`),
        modules = path.join(ROOT, 'node_modules'),
        tsconfig = path.join(dir, 'tsconfig.json');

    // Every checkout (worktrees included) shares the extracted archive; its dependencies must be this
    // checkout's, and a junction left by a removed checkout dangles
    if (fs.existsSync(tsconfig)) {
        let link = path.join(dir, 'node_modules');

        if (path.resolve(fs.readlinkSync(link)) !== path.resolve(modules)) {
            fs.unlinkSync(link);
            fs.symlinkSync(modules, link, 'junction');
        }

        return tsconfig;
    }

    let archive: Buffer;

    try {
        // A shallow checkout, as CI makes, holds only its own commit
        if (cp.spawnSync('git', ['cat-file', '-e', `${BASE}^{commit}`], { cwd: ROOT, stdio: 'ignore' }).status !== 0) {
            cp.execFileSync('git', ['fetch', '--quiet', '--depth=1', 'origin', BASE], { cwd: ROOT, stdio: 'ignore', timeout: 60_000 });
        }

        // The recording holds offsets, so its sources keep the line endings they were committed with
        archive = cp.execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'archive', '--format=tar', BASE], {
            cwd: ROOT,
            maxBuffer: 1 << 30,
            stdio: ['ignore', 'pipe', 'ignore']
        });
    }
    catch {
        return undefined;
    }

    let staging = `${dir}.${process.pid}`;

    // Temp cleanup can delete the archive's top-level files and leave the directory, which no rename replaces
    remove(dir);
    fs.mkdirSync(staging, { recursive: true });
    cp.execFileSync('tar', ['-x', '-C', staging], { input: archive });
    fs.symlinkSync(modules, path.join(staging, 'node_modules'), 'junction');

    try {
        fs.renameSync(staging, dir);
    }
    catch (error) {
        remove(staging);

        if (fs.existsSync(tsconfig)) {
            return tsconfig;
        }

        throw error;
    }

    return tsconfig;
}

function location(value: SourceLocation, root: string): SourceLocation {
    return { ...value, fileName: relative(value.fileName, root) };
}

// The frozen archive sits in the temp directory, which can be on another drive than this checkout's
// dependencies; a path outside the archive is pinned relative to the checkout instead
function relative(fileName: string, root: string): string {
    let result = path.relative(root, fileName);

    if (path.isAbsolute(result) || result.startsWith('..')) {
        result = `${REPO}${path.relative(ROOT, fileName)}`;
    }

    return result.replace(/\\/g, '/');
}

// The junction goes first so the recursive removal cannot reach this checkout's dependencies
function remove(directory: string): void {
    fs.rmSync(path.join(directory, 'node_modules'), { force: true });
    fs.rmSync(directory, { force: true, recursive: true });
}

function serialize(diagnostics: readonly Diagnostic[], root: string): unknown[] {
    let out: unknown[] = [];

    for (let i = 0, n = diagnostics.length; i < n; i++) {
        let diagnostic = diagnostics[i];

        out.push({
            ...diagnostic,
            fixes: diagnostic.fixes?.map((fix) => ({
                ...fix,
                edits: fix.edits.map((edit) => ({ ...edit, fileName: relative(edit.fileName, root) }))
            })),
            location: location(diagnostic.location, root),
            related: diagnostic.related.map((related) => ({ ...related, location: location(related.location, root) }))
        });
    }

    return out;
}


describe('guard golden findings', () => {
    for (let [name, resolve] of Object.entries(PROJECTS)) {
        it(name, async (context) => {
            let tsconfig = resolve();

            if (tsconfig === undefined) {
                context.skip();

                return;
            }

            let guard = await analyzer(),
                config = guard.loadConfigFromTsconfig(tsconfig),
                file = path.join(DIRECTORY, `${name}.json`),
                opened = buildProgram(tsconfig);

            if (config === undefined) {
                throw new Error(`@esportsplus/typescript: golden: ${tsconfig} has no tsc-guard config`);
            }

            try {
                let recording: Recording = {
                        findings: serialize(guard.analyzeProgram(opened.program, opened.checker, config).diagnostics, path.dirname(tsconfig)),
                        fingerprint: fingerprint(opened.program.getSourceFileNames(), path.dirname(tsconfig))
                    },
                    text = JSON.stringify(recording, null, 4) + '\n';

                if (RECORD !== undefined) {
                    fs.mkdirSync(DIRECTORY, { recursive: true });
                    fs.writeFileSync(file, text);

                    return;
                }

                // A checkout with autocrlf turns the recording's line endings into CRLF
                let content = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'),
                    expected = JSON.parse(content) as Recording;

                // A sibling checkout drifts independently of this repo (its sources, its installed
                // dependencies); its pin only holds while the recorded program is the one on disk.
                // The frozen `self` archive never drifts, so it stays a hard pin.
                if (expected.fingerprint !== recording.fingerprint) {
                    if (name === 'self') {
                        throw new Error(`@esportsplus/typescript: golden: ${name} sources changed since recording; re-record against the baseline analyzer`);
                    }

                    context.skip(`golden: ${name} sources changed since recording; re-record with GOLDEN_RECORD to pin again`);

                    return;
                }

                expect(text).toBe(content);
            }
            finally {
                opened.dispose();
            }
        }, 120_000);
    }
});
