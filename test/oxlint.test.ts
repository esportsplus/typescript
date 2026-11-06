import { describe, expect, it } from 'vitest';
import { useTmpDir } from './cli/fixtures';
import oxlint from '~/oxlint';

import fs from 'fs';
import path from 'path';


function write(dir: string, name: string, text: string): string {
    let file = path.join(dir, name);

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);

    return fs.realpathSync(file);
}


describe('oxlint configs', () => {
    let tmpDir = useTmpDir('oxlint-configs-');

    it('lists the lookup candidates in order and finds the first that exists', () => {
        let root = tmpDir();

        expect(oxlint.candidates(root).map((file) => path.basename(file)))
            .toEqual(['oxlintrc.local.json', '.oxlintrc.json', 'oxlintrc.json']);
        expect(oxlint.find(root)).toBeUndefined();

        write(root, 'oxlintrc.json', '{}');
        write(root, '.oxlintrc.json', '{}');

        expect(oxlint.find(root)).toBe(path.join(root, '.oxlintrc.json'));
    });

    it('reads a chain of extends once each, past a cycle, a missing base and a non-path entry', () => {
        let a = write(tmpDir(), 'a.json', '{ "extends": ["./b.json", "./missing.json", 42] }'),
            b = write(tmpDir(), 'b.json', '// comment\n{ "extends": "./a.json", }');

        expect([...oxlint.chain(a, () => true).keys()]).toEqual([a, b]);
    });

    it('follows only the bases admitted, and reads nothing from a missing file', () => {
        let local = write(tmpDir(), 'local.json', '{ "extends": ["./skipped.json"] }');

        write(tmpDir(), 'skipped.json', '{}');

        expect([...oxlint.chain(local, () => false).keys()]).toEqual([local]);
        expect(oxlint.chain(path.join(tmpDir(), 'missing.json'), () => true).size).toBe(0);
    });

    it('reads an unparsable or non-object config as having no extends', () => {
        let broken = write(tmpDir(), 'broken.json', '{ "extends": '),
            nullish = write(tmpDir(), 'null.json', 'null');

        expect([...oxlint.chain(broken, () => true).values()]).toEqual([undefined]);
        expect([...oxlint.chain(nullish, () => true).values()]).toEqual([null]);
    });

    it('takes jsPlugins given as strings and as { specifier } objects', () => {
        let config = { jsPlugins: ['a', { name: 'b', specifier: '@s/b' }, { name: 'c' }, 42] };

        expect(oxlint.plugins(config)).toEqual(['a', '@s/b']);
        expect(oxlint.plugins({})).toEqual([]);
        expect(oxlint.plugins(undefined)).toEqual([]);
    });
});
