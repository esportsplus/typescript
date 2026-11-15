import { afterEach, describe, expect, it } from 'vitest';

import fs from 'fs';
import manifest from '~/compiler/manifest';
import os from 'os';
import path from 'path';


describe('manifest.find', () => {
    let directory: string;

    afterEach(() => {
        fs.rmSync(directory, { force: true, recursive: true });
    });

    it('finds no package for a file outside every package, wherever the process runs', () => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-'));

        expect(manifest.find(path.join(directory, 'nested', 'file.ts'))).toBeNull();
    });
});
