import { defineConfig } from 'vitest/config';
import path from 'path';


export default defineConfig({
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
            // The setup shim runs only inside the workers of a nested vitest run, where this run cannot see it;
            // its logic lives in `src/audit/collector.ts`, covered in-process
            exclude: ['src/audit/setup.ts'],
            include: ['src/**/*.ts'],
            provider: 'v8',
            reporter: ['json', 'json-summary', 'text'],
            thresholds: {
                'src/cli/diagnostics.ts': { branches: 66, functions: 98, lines: 84, statements: 85 },
                'src/cli/specifiers.ts': { branches: 85, functions: 84, lines: 83, statements: 85 },
                'src/cli/tsc.ts': { branches: 84, functions: 92, lines: 90, statements: 91 },
                'src/compiler/checker.ts': { branches: 92, functions: 98, lines: 95, statements: 96 },
                'src/compiler/coordinator.ts': { branches: 88, functions: 98, lines: 93, statements: 93 },
                'src/compiler/imports.ts': { branches: 86, functions: 98, lines: 95, statements: 95 },
                'src/compiler/language-service.ts': { branches: 85, functions: 86, lines: 90, statements: 89 },
                'src/compiler/manifest.ts': { branches: 81, functions: 98, lines: 88, statements: 89 },
                'src/compiler/plugins/cache.ts': { branches: 86, functions: 98, lines: 96, statements: 96 },
                'src/compiler/plugins/vite.ts': { branches: 84, functions: 88, lines: 94, statements: 93 },
                'src/compiler/plugins/vite/groups.ts': { branches: 80, functions: 98, lines: 92, statements: 93 },
                'src/compiler/plugins/vite/report.ts': { branches: 88, functions: 98, lines: 98, statements: 98 },
                'src/compiler/plugins/vite/state.ts': { branches: 81, functions: 98, lines: 98, statements: 98 },
                'src/compiler/references.ts': { branches: 82, functions: 95, lines: 88, statements: 88 },
                'src/compiler/sourcemap.ts': { branches: 85, functions: 98, lines: 94, statements: 94 },
                'src/compiler/uid.ts': { branches: 73, functions: 98, lines: 98, statements: 98 },
                'src/guard/adapter.ts': { branches: 79, functions: 98, lines: 98, statements: 98 },
                'src/guard/async/calls.ts': { branches: 66, functions: 98, lines: 89, statements: 89 },
                'src/guard/async/channel.ts': { branches: 80, functions: 95, lines: 88, statements: 88 },
                'src/guard/async/loop.ts': { branches: 85, functions: 98, lines: 91, statements: 91 },
                'src/guard/async/returns.ts': { branches: 91, functions: 98, lines: 94, statements: 95 },
                'src/guard/async/signal.ts': { branches: 81, functions: 98, lines: 93, statements: 94 },
                'src/guard/async/timeout.ts': { branches: 90, functions: 98, lines: 92, statements: 93 },
                'src/guard/async/value.ts': { branches: 98, functions: 73, lines: 85, statements: 85 },
                'src/guard/checker.ts': { branches: 85, functions: 93, lines: 96, statements: 95 },
                'src/guard/complexity/check.ts': { branches: 81, functions: 98, lines: 98, statements: 98 },
                'src/guard/complexity/measure.ts': { branches: 92, functions: 98, lines: 92, statements: 93 },
                'src/guard/crap/check.ts': { branches: 77, functions: 98, lines: 91, statements: 92 },
                'src/guard/exceptions/catch.ts': { branches: 69, functions: 90, lines: 81, statements: 81 },
                'src/guard/exceptions/channel.ts': { branches: 88, functions: 98, lines: 98, statements: 98 },
                'src/guard/exceptions/derive.ts': { branches: 67, functions: 90, lines: 79, statements: 79 },
                'src/guard/exceptions/diagnostics.ts': { branches: 88, functions: 98, lines: 94, statements: 94 },
                'src/guard/exceptions/env.ts': { branches: 84, functions: 98, lines: 85, statements: 85 },
                'src/guard/exceptions/escape.ts': { branches: 86, functions: 98, lines: 96, statements: 96 },
                'src/guard/exceptions/jsdoc.ts': { branches: 48, functions: 98, lines: 93, statements: 84 },
                'src/guard/exceptions/resolve-js.ts': { branches: 73, functions: 98, lines: 81, statements: 81 },
                'src/guard/exceptions/swallow.ts': { branches: 87, functions: 98, lines: 95, statements: 95 },
                'src/guard/exceptions/value.ts': { branches: 66, functions: 92, lines: 90, statements: 84 },
                'src/guard/kernel/ast.ts': { branches: 86, functions: 98, lines: 91, statements: 91 },
                'src/guard/kernel/cache.ts': { branches: 87, functions: 98, lines: 98, statements: 98 },
                'src/guard/kernel/config.ts': { branches: 96, functions: 98, lines: 98, statements: 98 },
                'src/guard/kernel/fixpoint.ts': { branches: 88, functions: 86, lines: 93, statements: 93 },
                'src/guard/kernel/format.ts': { branches: 58, functions: 78, lines: 68, statements: 68 },
                'src/guard/kernel/graph.ts': { branches: 91, functions: 98, lines: 96, statements: 96 },
                'src/guard/kernel/ids.ts': { branches: 93, functions: 98, lines: 98, statements: 98 },
                'src/guard/kernel/program.ts': { branches: 48, functions: 98, lines: 86, statements: 86 },
                'src/guard/loc/check.ts': { branches: 98, functions: 98, lines: 98, statements: 98 },
                'src/guard/loc/discover.ts': { branches: 83, functions: 98, lines: 94, statements: 95 },
                'src/guard/overlay/load.ts': { branches: 86, functions: 98, lines: 92, statements: 92 },
                'src/guard/resources/ast.ts': { branches: 94, functions: 98, lines: 98, statements: 98 },
                'src/guard/resources/channel.ts': { branches: 88, functions: 98, lines: 98, statements: 98 },
                'src/guard/resources/diagnostics.ts': { branches: 87, functions: 98, lines: 94, statements: 95 },
                'src/guard/resources/discharge.ts': { branches: 90, functions: 94, lines: 94, statements: 93 },
                'src/guard/resources/env.ts': { branches: 93, functions: 98, lines: 96, statements: 96 },
                'src/guard/resources/fixes.ts': { branches: 81, functions: 98, lines: 90, statements: 90 },
                'src/guard/resources/value.ts': { branches: 48, functions: 73, lines: 71, statements: 71 },
                'src/lsp/bin.ts': { branches: 98, functions: 98, lines: 0, statements: 0 },
                'src/lsp/diagnostics.ts': { branches: 90, functions: 85, lines: 95, statements: 93 },
                'src/lsp/server.ts': { branches: 0, functions: 0, lines: 0, statements: 0 },
                'src/lsp/workspace.ts': { branches: 15, functions: 40, lines: 48, statements: 48 },
                'src/shared.ts': { branches: 64, functions: 98, lines: 91, statements: 91 },
                'src/timing.ts': { branches: 31, functions: 64, lines: 55, statements: 55 },
                'src/tsconfig.ts': { branches: 76, functions: 98, lines: 80, statements: 81 },
            }
        },
        // Every `build` a test runs would otherwise end in an oxlint run over its fixture; the lint tests
        // turn it back on. The checks cache is off so no suite is answered by an earlier run's pass
        env: {
            ESPORTSPLUS_CHECK_CACHE: '0',
            ESPORTSPLUS_LINT: '0'
        },
        include: ['test/**/*.test.ts']
    }
});
