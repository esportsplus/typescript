import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pathToFileURL } from 'url';
import { scratch } from './scratch';

import fs from 'fs';
import path from 'path';


// Two copies of the built package, as linked installs and worktrees load them
let build = path.join(process.cwd(), 'build'),
    { cleanup, dir: directory } = scratch('shared-', true),
    version = (JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as { version: string }).version;


function copy(name: string, at: string, module = 'language-service'): string {
    let root = path.join(directory, name);

    fs.cpSync(build, path.join(root, 'build'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: '@esportsplus/typescript', type: 'module', version: at }));

    return pathToFileURL(path.join(root, 'build', 'compiler', `${module}.js`)).href;
}


beforeAll(() => {
    if (!fs.existsSync(path.join(build, 'compiler', 'language-service.js'))) {
        throw new Error('@esportsplus/typescript: shared.test: build/ is missing; run `pnpm build` first');
    }
});

afterAll(() => {
    cleanup();
});


describe('one package state per process', () => {
    it('shares one language service between copies of the same version', async () => {
        let a = (await import(copy('a', version))) as { default: unknown },
            b = (await import(copy('b', version))) as { default: unknown };

        expect(a.default).toBe(b.default);
    });

    it('names ids inside the scope another copy opened', async () => {
        type Uid = { (name: string): string; scope: <T>(root: string, fileName: string, code: string, run: () => T) => T };

        let a = (await import(copy('d', version, 'uid'))) as { default: Uid },
            b = (await import(copy('e', version, 'uid'))) as { default: Uid },
            named = (uid: Uid): string => a.default.scope('/project', '/project/a.ts', '', () => uid('x'));

        expect(named(b.default)).toBe(named(a.default));
        expect(b.default('x')).not.toBe(named(b.default));
    });

    it('fails, naming both copies, when another version is loaded', async () => {
        await expect(import(copy('c', '0.0.0-other'))).rejects.toThrow(
            new RegExp(`two versions are loaded in one process, ${version.replace(/\./g, '\\.')} from .*a and 0\\.0\\.0-other from .*c`)
        );
    });
});
