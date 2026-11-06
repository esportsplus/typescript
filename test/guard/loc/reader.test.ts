import { describe, expect, it } from 'vitest';

import fs from 'node:fs';
import path from 'node:path';

import { createFixtureDir } from '../../cli/fixtures';

import reader from '~/guard/loc/reader';


describe('loc — reader', () => {
    it('reads a file once and an unreadable one as undefined', () => {
        let dir = createFixtureDir('.fixture-reader-'),
            file = path.join(dir, 'a.css'),
            read = reader();

        try {
            fs.writeFileSync(file, 'a {}');
            expect(read(file)).toBe('a {}');
            fs.writeFileSync(file, 'b {}');
            expect(read(file)).toBe('a {}');
            expect(read(dir)).toBeUndefined();
            expect(read(path.join(dir, 'missing.css'))).toBeUndefined();
        }
        finally {
            fs.rmSync(dir, { force: true, recursive: true });
        }
    });
});
