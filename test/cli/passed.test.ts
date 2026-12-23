import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTmpDir } from './fixtures';
import lint from '~/cli/lint';
import passed from '~/cli/passed';

import fs from 'fs';
import path from 'path';


const CONFIG = '.oxlintrc.json';

const SHARED_CONFIG = path.resolve(import.meta.dirname, '../../oxlintrc.json').replace(/\\/g, '/');


// Backdated, so a file the test wrote a moment ago reads as older than the build
function write(file: string, text: string, modified = new Date(0)): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    fs.utimesSync(file, modified, modified);
}


describe('passed', () => {
    let source: string,
        tmpDir = useTmpDir('tsc-passed-'),
        tsconfig: string;

    let open = (extra: string[] = [], settings: string[] = []): NonNullable<ReturnType<typeof passed.open>> => {
        return passed.open('check', passed.inputs(tsconfig, [source], Date.now()), extra, settings)!;
    };

    beforeEach(() => {
        source = path.join(tmpDir(), 'src', 'index.ts');
        tsconfig = path.join(tmpDir(), 'tsconfig.json');
        fs.mkdirSync(path.join(tmpDir(), 'node_modules'));
        write(path.join(tmpDir(), 'package.json'), '{"type":"module"}');
        write(path.join(tmpDir(), 'pnpm-lock.yaml'), 'lockfileVersion: 9');
        write(source, 'export let value = 1;\n');
        write(tsconfig, '{}');
        vi.stubEnv('ESPORTSPLUS_CHECK_CACHE', '1');

        return () => {
            vi.unstubAllEnvs();
        };
    });

    it('answers with what the check printed when nothing it read has changed', () => {
        expect(open().output).toBeUndefined();

        open().keep('line\nother\n');

        expect(open().output).toBe('line\nother\n');
    });

    it.each([
        ['a source', 'src/index.ts'],
        ['the lockfile', 'pnpm-lock.yaml'],
        ['the package.json above a source', 'package.json'],
        ['the tsconfig', 'tsconfig.json'],
        ['a file only the check reads', 'extra.txt']
    ])('forgets the pass once %s changes', (_, name) => {
        let extra = [path.join(tmpDir(), 'extra.txt')];

        open(extra).keep('');
        expect(open(extra).output).toBe('');

        write(path.join(tmpDir(), name), '{ }');
        expect(open(extra).output).toBeUndefined();
    });

    it('forgets the pass under other settings or another set of files', () => {
        open([], ['a']).keep('');

        expect(open([], ['a']).output).toBe('');
        expect(open([], ['b']).output).toBeUndefined();
        expect(passed.open('check', passed.inputs(tsconfig, [source, 'bundled:///libs/lib.d.ts'], Date.now()), [], ['a'])?.output).toBeUndefined();
    });

    it('keeps nothing when an input changed while the build ran', () => {
        let known = open();

        write(source, 'export let value = 2;\n', new Date(Date.now() + 60_000));
        known.keep('');
        write(source, 'export let value = 1;\n');

        expect(open().output).toBeUndefined();
    });

    it('is off under ESPORTSPLUS_CHECK_CACHE=0', () => {
        vi.stubEnv('ESPORTSPLUS_CHECK_CACHE', '0');

        expect(passed.open('check', passed.inputs(tsconfig, [source], Date.now()))).toBeNull();
    });

    describe('through the lint', () => {
        let run = async (): Promise<[number, string]> => {
            let output: string[] = [],
                stdout = vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
                    output.push(String(text));

                    return true;
                });

            try {
                return [
                    await lint.start(tsconfig, undefined, [source], passed.inputs(tsconfig, [source], Date.now())).finish(),
                    output.join('')
                ];
            }
            finally {
                stdout.mockRestore();
            }
        };

        beforeEach(() => {
            vi.stubEnv('ESPORTSPLUS_LINT', '1');
            write(source, 'debugger;\n\nexport let value = 1;\n');
        });

        it('reprints the warnings of a pass, and lints again once its config turns them into errors', async () => {
            write(path.join(tmpDir(), CONFIG), JSON.stringify({ extends: [SHARED_CONFIG], rules: { 'no-debugger': 'warn' } }));

            let first = await run(),
                spawned = vi.spyOn(fs, 'mkdtempSync');

            expect(first[0]).toBe(0);
            expect(first[1]).toContain('no-debugger');
            expect(await run()).toEqual(first);
            expect(spawned).not.toHaveBeenCalled();
            spawned.mockRestore();

            write(path.join(tmpDir(), CONFIG), JSON.stringify({ extends: [SHARED_CONFIG] }));
            expect((await run())[0]).toBe(1);
        });

        it('lints a file the project does not compile once it is added beside the sources', async () => {
            write(source, 'export let value = 1;\n');
            expect((await run())[0]).toBe(0);

            write(path.join(tmpDir(), 'src', 'loose.js'), 'debugger;\n');
            expect((await run())[0]).toBe(1);
        });

        it('never keeps a failed lint', async () => {
            expect((await run())[0]).toBe(1);
            expect((await run())[0]).toBe(1);
        });

        it('never keeps a lint whose config loads a local plugin', async () => {
            write(path.join(tmpDir(), 'plugin.js'), 'export default { meta: { name: "local" }, rules: {} };\n');
            write(path.join(tmpDir(), CONFIG), JSON.stringify({ extends: [SHARED_CONFIG], jsPlugins: ['./plugin.js'], rules: { 'no-debugger': 'off' } }));

            expect((await run())[0]).toBe(0);
            expect(fs.existsSync(path.join(tmpDir(), 'node_modules', '.cache'))).toBe(false);
        });
    });
});
