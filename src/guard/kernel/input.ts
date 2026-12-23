import fs from 'fs';
import path from 'path';


const BACKSLASH = /\\/g;

const SEPARATOR = '\0';


// The files under `root` a glob matches, sorted
const expand = (root: string, glob: string): string[] => {
    return fs.globSync(glob, { cwd: root, exclude: (name) => path.basename(name) === 'node_modules' })
        .map((file) => path.join(root, file).replace(BACKSLASH, '/'))
        .sort();
};

// An input naming whatever a glob matches, so a file that starts or stops matching changes the run's inputs
const pattern = (root: string, glob: string): string => root + SEPARATOR + glob;

// The files a pattern input matches now, undefined for an input that is a file
const matches = (input: string): string[] | undefined => {
    let at = input.indexOf(SEPARATOR);

    return at === -1 ? undefined : expand(input.slice(0, at), input.slice(at + 1));
};


export default { expand, matches, pattern };
