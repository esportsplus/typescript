import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';


type Scratch = {
    cleanup: () => void;
    dir: string;
};


const MODULES = path.resolve(import.meta.dirname, '..', 'node_modules');

const ROOT = path.join(os.tmpdir(), 'esportsplus-typescript-scratch');


function unlink(link: string): void {
    try {
        if (fs.lstatSync(link).isSymbolicLink()) {
            fs.unlinkSync(link);
        }
    }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw error;
        }
    }
}


// A directory outside the checkout, so a killed run leaves nothing for the gate to pick up; `modules`
// links its node_modules to this checkout's, for fixtures resolving the repo's dependencies. The real
// path, as the OS temp directory can be reported through a short name or another drive-letter case
const scratch = (prefix: string, modules = false): Scratch => {
    fs.mkdirSync(ROOT, { recursive: true });

    let dir = fs.realpathSync.native(fs.mkdtempSync(path.join(ROOT, prefix))),
        link = path.join(dir, 'node_modules');

    if (modules) {
        fs.symlinkSync(MODULES, link, 'junction');
    }

    return {
        cleanup: () => {
            unlink(link);
            fs.rmSync(dir, { force: true, recursive: true });
        },
        dir
    };
};


export { scratch };
export type { Scratch };
