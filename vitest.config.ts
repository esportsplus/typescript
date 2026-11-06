import { defineConfig } from 'vitest/config';
import path from 'path';

import type { Plugin } from 'vite';


// Coverage thresholds hold one entry per file below 100%, which `autoUpdate` raises in place as coverage
// improves; vitest has no "files without an entry" bucket (its global thresholds apply to every file), so
// this derives one from the entries and holds every other file, a new one included, to 100%
function ratchet(): Plugin {
    return {
        config(config) {
            let thresholds = config.test!.coverage!.thresholds!,
                files = Object.keys(thresholds).filter((key) => key.startsWith('src/'));

            Object.assign(thresholds, { [files.length > 1 ? `!{${files.join(',')}}` : `!${files[0]}`]: { 100: true, perFile: true } });
        },
        name: 'coverage-ratchet'
    };
}


export default defineConfig({
    plugins: [ratchet()],
    resolve: {
        alias: {
            '~': path.resolve(import.meta.dirname, 'src')
        }
    },
    test: {
        benchmark: {
            include: ['bench/**/*.bench.ts']
        },
        coverage: {
            include: ['src/**/*.ts'],
            provider: 'v8',
            reporter: ['json', 'json-summary', 'text'],
            thresholds: {
                autoUpdate: true,
                'src/audit/audit.ts': { branches: 95.23, functions: 100, lines: 95.23, statements: 95.23 },
                'src/audit/cli.ts': { branches: 0, functions: 100, lines: 0, statements: 0 },
                'src/audit/findings.ts': { branches: 70.58, functions: 100, lines: 100, statements: 100 },
                'src/audit/format.ts': { branches: 91.66, functions: 100, lines: 100, statements: 100 },
                'src/audit/run.ts': { branches: 89.87, functions: 100, lines: 100, statements: 100 },
                'src/audit/setup.ts': { branches: 0, functions: 0, lines: 0, statements: 0 },
                'src/audit/smells.ts': { branches: 83.44, functions: 100, lines: 94.64, statements: 94.82 },
                'src/audit/static.ts': { branches: 85.48, functions: 100, lines: 99.2, statements: 99.29 },
                'src/audit/v8.ts': { branches: 87.5, functions: 100, lines: 95.83, statements: 96.87 },
                'src/cli/diagnostics.ts': { branches: 68, functions: 100, lines: 86.88, statements: 87.69 },
                'src/cli/specifiers.ts': { branches: 87.06, functions: 86.66, lines: 85.31, statements: 87.19 },
                'src/cli/tsc.ts': { branches: 74.6, functions: 82.35, lines: 82.49, statements: 82.75 },
                'src/compiler/checker.ts': { branches: 94.73, functions: 100, lines: 97.93, statements: 98.14 },
                'src/compiler/coordinator.ts': { branches: 90.9, functions: 100, lines: 95.2, statements: 95.44 },
                'src/compiler/imports.ts': { branches: 88.88, functions: 100, lines: 97.53, statements: 97.84 },
                'src/compiler/language-service.ts': { branches: 87.78, functions: 88.88, lines: 92.78, statements: 91.64 },
                'src/compiler/manifest.ts': { branches: 83.33, functions: 100, lines: 90.47, statements: 91.3 },
                'src/compiler/plugins/cache.ts': { branches: 91.37, functions: 100, lines: 98.66, statements: 98.78 },
                'src/compiler/plugins/vite.ts': { branches: 86.16, functions: 90.32, lines: 96.42, statements: 95.6 },
                'src/compiler/plugins/vite/groups.ts': { branches: 82.6, functions: 100, lines: 94.59, statements: 95.65 },
                'src/compiler/plugins/vite/report.ts': { branches: 90, functions: 100, lines: 100, statements: 100 },
                'src/compiler/plugins/vite/state.ts': { branches: 83.33, functions: 100, lines: 100, statements: 100 },
                'src/compiler/references.ts': { branches: 84.43, functions: 97.43, lines: 90.13, statements: 90 },
                'src/compiler/sourcemap.ts': { branches: 87.34, functions: 100, lines: 96.46, statements: 96.84 },
                'src/compiler/uid.ts': { branches: 75, functions: 100, lines: 100, statements: 100 },
                'src/guard/adapter.ts': { branches: 81.25, functions: 100, lines: 100, statements: 100 },
                'src/guard/async/calls.ts': { branches: 68.18, functions: 100, lines: 91.66, statements: 91.66 },
                'src/guard/async/channel.ts': { branches: 91.73, functions: 97.22, lines: 94.77, statements: 94.26 },
                'src/guard/async/loop.ts': { branches: 87.69, functions: 100, lines: 93.15, statements: 93.24 },
                'src/guard/async/returns.ts': { branches: 93.75, functions: 100, lines: 96.94, statements: 97.2 },
                'src/guard/async/signal.ts': { branches: 83.33, functions: 100, lines: 95.65, statements: 96.15 },
                'src/guard/async/timeout.ts': { branches: 92.56, functions: 100, lines: 94.84, statements: 95.19 },
                'src/guard/async/value.ts': { branches: 100, functions: 75, lines: 75, statements: 75 },
                'src/guard/checker.ts': { branches: 88.7, functions: 95.23, lines: 97.34, statements: 96.89 },
                'src/guard/complexity/check.ts': { branches: 83.33, functions: 100, lines: 100, statements: 100 },
                'src/guard/complexity/measure.ts': { branches: 93.2, functions: 100, lines: 93.96, statements: 94.16 },
                'src/guard/crap/check.ts': { branches: 77.14, functions: 100, lines: 93.5, statements: 94.11 },
                'src/guard/exceptions/catch.ts': { branches: 71.71, functions: 92.3, lines: 83.5, statements: 83.16 },
                'src/guard/exceptions/channel.ts': { branches: 90.9, functions: 100, lines: 100, statements: 100 },
                'src/guard/exceptions/derive.ts': { branches: 79.53, functions: 92.85, lines: 87.63, statements: 87.41 },
                'src/guard/exceptions/diagnostics.ts': { branches: 90, functions: 100, lines: 96.03, statements: 96.22 },
                'src/guard/exceptions/env.ts': { branches: 93.33, functions: 100, lines: 94.73, statements: 94.73 },
                'src/guard/exceptions/escape.ts': { branches: 88.23, functions: 100, lines: 98.96, statements: 98.96 },
                'src/guard/exceptions/jsdoc.ts': { branches: 50, functions: 100, lines: 94.73, statements: 86.36 },
                'src/guard/exceptions/resolve-js.ts': { branches: 75, functions: 100, lines: 81.81, statements: 81.81 },
                'src/guard/exceptions/swallow.ts': { branches: 89.58, functions: 100, lines: 97.18, statements: 97.24 },
                'src/guard/exceptions/value.ts': { branches: 83.78, functions: 100, lines: 98.85, statements: 94.28 },
                'src/guard/kernel/ast.ts': { branches: 92, functions: 100, lines: 100, statements: 100 },
                'src/guard/kernel/cache.ts': { branches: 82.14, functions: 100, lines: 100, statements: 100 },
                'src/guard/kernel/config.ts': { branches: 96.51, functions: 100, lines: 100, statements: 100 },
                'src/guard/kernel/fixpoint.ts': { branches: 90.47, functions: 88.88, lines: 95.61, statements: 95.68 },
                'src/guard/kernel/format.ts': { branches: 60, functions: 80, lines: 68.75, statements: 68.75 },
                'src/guard/kernel/graph.ts': { branches: 93.7, functions: 100, lines: 98.95, statements: 98.97 },
                'src/guard/kernel/ids.ts': { branches: 95.45, functions: 100, lines: 100, statements: 100 },
                'src/guard/kernel/program.ts': { branches: 33.33, functions: 100, lines: 70.58, statements: 70.58 },
                'src/guard/loc/check.ts': { branches: 97.29, functions: 100, lines: 100, statements: 100 },
                'src/guard/loc/discover.ts': { branches: 82.92, functions: 100, lines: 95.9, statements: 96.5 },
                'src/guard/overlay/load.ts': { branches: 88.6, functions: 100, lines: 94.54, statements: 94.54 },
                'src/guard/resources/ast.ts': { branches: 96.29, functions: 100, lines: 100, statements: 100 },
                'src/guard/resources/channel.ts': { branches: 90.9, functions: 100, lines: 100, statements: 100 },
                'src/guard/resources/diagnostics.ts': { branches: 89.28, functions: 100, lines: 96.84, statements: 96.93 },
                'src/guard/resources/discharge.ts': { branches: 92.72, functions: 96.42, lines: 96.38, statements: 95.5 },
                'src/guard/resources/env.ts': { branches: 95.55, functions: 100, lines: 98.03, statements: 98.07 },
                'src/guard/resources/fixes.ts': { branches: 87.09, functions: 100, lines: 91.66, statements: 91.89 },
                'src/guard/resources/value.ts': { branches: 83.33, functions: 75, lines: 81.81, statements: 81.81 },
                'src/lsp/bin.ts': { branches: 100, functions: 100, lines: 0, statements: 0 },
                'src/lsp/diagnostics.ts': { branches: 92.85, functions: 87.5, lines: 97.36, statements: 95.45 },
                'src/lsp/server.ts': { branches: 0, functions: 0, lines: 0, statements: 0 },
                'src/lsp/workspace.ts': { branches: 17.39, functions: 42.85, lines: 50, statements: 50 },
                'src/shared.ts': { branches: 66.66, functions: 100, lines: 93.75, statements: 93.75 },
                'src/timing.ts': { branches: 33.33, functions: 66.66, lines: 62.5, statements: 62.5 },
                'src/tsconfig.ts': { branches: 78.04, functions: 100, lines: 82.69, statements: 83.01 },
            }
        },
        include: ['test/**/*.test.ts']
    }
});
