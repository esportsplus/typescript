import { afterEach, describe, expect, it } from 'vitest';

import entries from '~/guard/deadcode/entries';
import path from 'path';


// An absolute path on this OS with every letter's case flipped (`C:/Proj` -> `c:/pROJ`)
function flip(file: string): string {
    return file.replace(/[a-z]/gi, (c) => c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase());
}


describe('deadcode — entry points on win32', () => {
    let platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

    afterEach(() => {
        Object.defineProperty(process, 'platform', platform);
    });

    it('matches project files whose path differs from the root only in case', () => {
        let root = path.resolve('/guard-entries/Proj').replace(/\\/g, '/'),
            index = flip(`${root}/src/index.ts`),
            bin = flip(`${root}/src/bin/cli.ts`);

        Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });

        let resolved = entries.resolve(
            { bin: './build/bin/cli.js', exports: { '.': './build/*.js' }, main: './build/index.js' },
            { outDir: `${root}/build`, rootDir: `${root}/src` },
            root,
            [index, bin],
            new Set()
        );

        expect([...resolved.files].sort()).toEqual([bin, index].sort());
    });
});
