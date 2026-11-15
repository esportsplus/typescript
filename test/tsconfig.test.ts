import { afterEach, describe, expect, it } from 'vitest';
import { configFiles } from '~/tsconfig';

import fs from 'fs';
import os from 'os';
import path from 'path';


describe('tsconfig extends', () => {
    let directory: string;

    afterEach(() => {
        fs.rmSync(directory, { force: true, recursive: true });
    });

    it('resolves a package base as TypeScript does, never through its JavaScript entry', () => {
        directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tsconfig-')));

        let write = (file: string, content: string) => {
                fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
                fs.writeFileSync(path.join(directory, file), content);
            },
            extending = (specifier: string) => {
                write('tsconfig.json', JSON.stringify({ extends: specifier }));

                return configFiles(path.join(directory, 'tsconfig.json')).map((file) => path.relative(directory, file).split(path.sep).join('/'));
            };

        write('node_modules/plain/package.json', JSON.stringify({ main: 'index.js', name: 'plain' }));
        write('node_modules/plain/index.js', 'module.exports = {};');
        write('node_modules/plain/tsconfig.json', '{}');
        write('node_modules/plain/tsconfig.base.json', '{}');
        write('node_modules/@scope/field/package.json', JSON.stringify({ main: 'index.js', name: '@scope/field', tsconfig: 'configs/base.json' }));
        write('node_modules/@scope/field/index.js', 'module.exports = {};');
        write('node_modules/@scope/field/configs/base.json', '{}');

        expect(extending('plain')).toEqual(['node_modules/plain/tsconfig.json', 'tsconfig.json']);
        expect(extending('plain/tsconfig.base')).toEqual(['node_modules/plain/tsconfig.base.json', 'tsconfig.json']);
        expect(extending('plain/index.js')).toEqual(['tsconfig.json']);
        expect(extending('@scope/field')).toEqual(['node_modules/@scope/field/configs/base.json', 'tsconfig.json']);
    });
});
