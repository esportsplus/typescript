import { describe, expect, it } from 'vitest';
import { text } from '~/audit/format';


describe('audit format', () => {
    it('prints only the summary when no test is flagged', () => {
        let output = text({
            findings: [],
            summary: {
                cached: 0, dropped: 0, dynamic: false, elapsed: 1500, failed: 0, files: 1, flagged: 0, redundant: 0,
                runtime: 0, saved: 0, skipped: 0, tests: 4, units: 0
            }
        }, Infinity);

        expect(output.split('\n')[0]).toBe('Tests: 4 in 1 files (static only)');
        expect(output.split('\n')).toContain('Audit: 1.5 s');
    });

    it('lists reasons with their detail, if any, and leaves out the runtime of a test that never ran', () => {
        let output = text({
            findings: [{
                covered: null, duration: null, file: 'a.spec.ts', line: 3, name: 'waits',
                reasons: [{ code: 'todo' }, { code: 'sleep', detail: 'fixed waits: 1' }], score: 25, unique: null
            }],
            summary: {
                cached: 0, dropped: 0, dynamic: false, elapsed: 0, failed: 0, files: 1, flagged: 1, redundant: 0,
                runtime: 0, saved: 0, skipped: 0, tests: 1, units: 0
            }
        }, Infinity);

        expect(output.split('\n')[0]).toMatch(/a\.spec\.ts:3\s+waits\s+\[todo; sleep \(fixed waits: 1\)\]$/);
    });
});
