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
        // `json` writes coverage/coverage-final.json, which tsc-guard's `crap` channel reads; `include`
        // lists sources no test loads, at 0%, so they are scored rather than skipped
        coverage: {
            include: ['src/**/*.ts'],
            provider: 'v8',
            reporter: ['json', 'text-summary']
        },
        include: ['test/**/*.test.ts']
    }
});
