import fs from 'fs';
import input from '../kernel/input';
import path from 'path';


type Pages = {
    // Paths relative to the root
    readonly files: string[];
    readonly packages: string[];
};


const COMMENT = /<!--[\s\S]*?-->/g;

const EXTERNAL = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;

const LOCAL = /^\.{0,2}\//;

const PAGES = '*.html';

const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;

const SOURCE = /(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])([^'"\n]+)\1/g;

const SUFFIX = /[?#].*$/;


// `/x`, `./x` and `x` all name a file under the root, where the page is
function local(target: string): string {
    return './' + path.posix.join('/', target.replace(SUFFIX, '')).slice(1);
}


// What the root's HTML pages load, as Vite takes them for an app's entry points: each `<script src>`, and
// the imports of inline scripts
const load = (root: string, inputs: Set<string>): Pages => {
    let files: string[] = [],
        packages: string[] = [];

    inputs.add(input.pattern(root, PAGES));

    for (let page of input.expand(root, PAGES)) {
        inputs.add(page);

        for (let [, attributes, body] of fs.readFileSync(page, 'utf8').replace(COMMENT, '').matchAll(SCRIPT)) {
            let source = SOURCE.exec(attributes!),
                target = source?.[1] ?? source?.[2] ?? source?.[3];

            if (target !== undefined) {
                if (target !== '' && !EXTERNAL.test(target)) {
                    files.push(local(target));
                }

                continue;
            }

            for (let [, , specifier] of body!.matchAll(SPECIFIER)) {
                if (LOCAL.test(specifier!)) {
                    files.push(local(specifier!));
                }
                else {
                    packages.push(specifier!);
                }
            }
        }
    }

    return { files, packages };
};


export default { load };
