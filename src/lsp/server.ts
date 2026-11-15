import * as NodeFS from 'node:fs';
import * as NodePath from 'node:path';

import { CodeActionKind, createConnection, ProposedFeatures, StreamMessageReader, StreamMessageWriter, TextDocuments, TextDocumentSyncKind } from 'vscode-languageserver/node';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TextDocument } from 'vscode-languageserver-textdocument';

import { codeActionsAt, DiagnosticSeverity, groupByFile, hoverAt } from './diagnostics';
import { AnalyzeWorkspace } from './workspace';
import { severityOf } from '../guard/kernel/config';

import type { Connection } from 'vscode-languageserver/node';
import type { DocumentResolver } from './diagnostics';
import type { Diagnostic as AnalyzeDiagnostic } from '../guard/kernel/types';


// Windows hands back file URIs with inconsistent drive-letter casing and percent
// encoding; a case-folded absolute path is the only stable key across the native
// program's file names and the client's document URIs.
function pathKey(fileName: string): string {
    let resolved = NodePath.resolve(fileName);

    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

// Map a finding's effective severity to its editor squiggle: `warn` → Warning,
// `info` → Information, anything else (error) → Error.
function lspSeverity(severity: string | undefined): DiagnosticSeverity {
    if (severity === 'warn') {
        return DiagnosticSeverity.Warning;
    }

    if (severity === 'info') {
        return DiagnosticSeverity.Information;
    }

    return DiagnosticSeverity.Error;
}

function findTsconfig(rootDir: string): string | undefined {
    let candidate = NodePath.join(rootDir, 'tsconfig.json');

    return NodeFS.existsSync(candidate) ? candidate : undefined;
}

function rootFromInitialize(params: { rootUri?: string | null; workspaceFolders?: ReadonlyArray<{ uri: string }> | null }): string | undefined {
    let folder = params.workspaceFolders?.[0]?.uri ?? params.rootUri ?? undefined;

    return folder ? fileURLToPath(folder) : undefined;
}


// Wire an analyze language server onto a JSON-RPC connection. The native compiler
// serves standard TypeScript features; this server publishes only analyze's
// throw-safety diagnostics, so a client attaches it alongside the native LSP.
const createServer = (connection: Connection): void => {
    let analyzed = new Map<string, AnalyzeDiagnostic[]>(),
        documents = new TextDocuments(TextDocument),
        pending = new Set<string>(),
        published = new Set<string>(),
        timer: ReturnType<typeof setTimeout> | undefined,
        workspace: AnalyzeWorkspace | undefined;

    // Publish (or clear) the single tsconfig.json diagnostic that reports a
    // rejected/legacy `tsc-guard` key. The workspace keeps `config` undefined while
    // an error stands, so analysis stays inert until the config loads cleanly.
    function publishConfigError(): void {
        if (!workspace) {
            return;
        }

        let uri = pathToFileURL(workspace.configPath).toString();

        if (workspace.configError) {
            void connection.sendDiagnostics({
                diagnostics: [{
                    message: workspace.configError,
                    range: { end: { character: 0, line: 0 }, start: { character: 0, line: 0 } },
                    severity: DiagnosticSeverity.Error,
                    source: 'analyze',
                }],
                uri,
            });
            published.add(uri);
        }
        else if (published.has(uri)) {
            void connection.sendDiagnostics({ diagnostics: [], uri });
            published.delete(uri);
        }
    }

    function restore(changed: ReadonlyArray<string>): void {
        for (let i = 0, n = changed.length; i < n; i++) {
            pending.add(changed[i]!);
        }
    }

    // The native API reads files from disk, so unsaved buffers are not reflected;
    // analysis runs on open and on save against the last-saved project state.
    function runAnalysis(): void {
        timer = undefined;

        if (!workspace) {
            return;
        }

        publishConfigError();

        if (!workspace.config) {
            return;
        }

        let config = workspace.config,
            changed = [...pending],
            result: ReturnType<AnalyzeWorkspace['analyze']>;

        pending.clear();

        // Runs from a timer, so a throw would take the server down; the changed files are kept
        // for the next run, which would otherwise never refresh them
        try {
            workspace.refresh(changed);
        }
        catch (error) {
            restore(changed);
            connection.console.error(`analyze: snapshot refresh failed — ${error instanceof Error ? error.message : String(error)}`);
            return;
        }

        try {
            result = workspace.analyze();
        }
        catch (error) {
            restore(changed);
            connection.console.error(`analyze: analysis failed — ${error instanceof Error ? error.message : String(error)}`);
            return;
        }

        if (!result) {
            return;
        }

        // Keep the raw findings per file so hover and code-action requests can look
        // them up by position without re-running analysis.
        analyzed = new Map();

        for (let diagnostic of result.diagnostics) {
            let key = pathKey(diagnostic.location.fileName),
                list = analyzed.get(key);

            if (!list) {
                list = [];
                analyzed.set(key, list);
            }

            list.push(diagnostic);
        }

        let openByPath = new Map(documents.all().map((document) => [pathKey(fileURLToPath(document.uri)), document])),
            resolve: DocumentResolver = (fileName) => openByPath.get(pathKey(fileName)),
            severity = (diagnostic: AnalyzeDiagnostic) => lspSeverity(severityOf(diagnostic, config)),
            uriOf = (fileName: string) => openByPath.get(pathKey(fileName))?.uri ?? pathToFileURL(fileName).toString(),
            grouped = groupByFile(result.diagnostics, severity, resolve, uriOf),
            next = new Set<string>();

        // A standing config-error diagnostic on tsconfig.json is not a finding, so
        // keep it out of the stale-clear sweep below.
        if (workspace.configError) {
            next.add(pathToFileURL(workspace.configPath).toString());
        }

        for (let [fileName, diagnostics] of grouped) {
            let uri = uriOf(fileName);

            next.add(uri);
            void connection.sendDiagnostics({ diagnostics, uri });
        }

        for (let uri of published) {
            if (!next.has(uri)) {
                void connection.sendDiagnostics({ diagnostics: [], uri });
            }
        }

        published = next;
    }

    function schedule(changed: ReadonlyArray<string>): void {
        for (let i = 0, n = changed.length; i < n; i++) {
            pending.add(changed[i]!);
        }

        if (timer !== undefined) {
            clearTimeout(timer);
        }

        timer = setTimeout(runAnalysis, 300);
    }

    // Both shutdown and a bare exit end the session; whichever comes second finds nothing left
    function stop(): void {
        if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
        }

        workspace?.dispose();
        workspace = undefined;
    }

    connection.onInitialize((params) => {
        let root = rootFromInitialize(params);

        if (root) {
            let tsconfig = findTsconfig(root);

            if (tsconfig) {
                workspace = new AnalyzeWorkspace(tsconfig);
            }
        }

        return {
            capabilities: {
                codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix] },
                hoverProvider: true,
                textDocumentSync: TextDocumentSyncKind.Incremental,
            },
        };
    });

    connection.onInitialized(() => {
        if (workspace) {
            schedule([]);
        }
    });

    connection.onShutdown(stop);
    connection.onExit(stop);

    connection.onHover((params) => {
        let document = documents.get(params.textDocument.uri);

        if (!document) {
            return null;
        }

        let diagnostics = analyzed.get(pathKey(fileURLToPath(params.textDocument.uri)));

        return diagnostics ? hoverAt(diagnostics, document.offsetAt(params.position), document) ?? null : null;
    });

    connection.onCodeAction((params) => {
        let document = documents.get(params.textDocument.uri);

        if (!document) {
            return [];
        }

        let target = pathKey(fileURLToPath(params.textDocument.uri)),
            diagnostics = analyzed.get(target);

        if (!diagnostics) {
            return [];
        }

        let uriOf = (fileName: string) => (pathKey(fileName) === target ? params.textDocument.uri : pathToFileURL(fileName).toString());

        return codeActionsAt(diagnostics, document.offsetAt(params.range.start), document.offsetAt(params.range.end), document, uriOf);
    });

    documents.onDidOpen((event) => schedule([fileURLToPath(event.document.uri)]));

    documents.onDidSave((event) => {
        let fileName = fileURLToPath(event.document.uri);

        if (workspace && NodePath.basename(fileName) === 'tsconfig.json') {
            workspace.reloadConfig();
        }

        schedule([fileName]);
    });

    documents.listen(connection);
    connection.listen();
};

// Start a stdio-based analyze language server. Clients (the T3 Code file viewer,
// or any LSP host) spawn this and connect it beside the native TypeScript server.
const startServer = (): void => {
    createServer(createConnection(ProposedFeatures.all, new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout)));
};


export { createServer, startServer };
