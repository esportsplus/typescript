import { pathToFileURL } from 'url';

import type { Coverage } from './types';


type ScriptCoverage = {
    functions: ReadonlyArray<{ ranges: ReadonlyArray<{ count: number; endOffset: number; startOffset: number }> }>;
    url: string;
};


const CHILDREN = 'children';

// Read by the setup file inside each vitest worker
const OUTPUT_ENV = 'ESPORTSPLUS_TEST_AUDIT_OUTPUT';

const ROOT_ENV = 'ESPORTSPLUS_TEST_AUDIT_ROOT';


function executed(script: ScriptCoverage): boolean {
    let functions = script.functions;

    for (let i = 0, n = functions.length; i < n; i++) {
        if (functions[i]!.ranges[0]!.count > 0) {
            return true;
        }
    }

    return false;
}


// The project's executed scripts, outside node_modules. Every range is kept, uncalled ones too: a
// zero-count range is what tells an uncalled closure apart from the covered function around it.
// `prefix` keeps a subprocess's scripts apart from the worker's: the same file there runs as
// different code (built or type-stripped rather than vite-transformed), so its offsets differ.
const flatten = (scripts: ReadonlyArray<ScriptCoverage>, root: string, prefix = ''): Coverage => {
    let base = pathToFileURL(root).href.toLowerCase() + '/',
        coverage: Coverage = {};

    for (let i = 0, n = scripts.length; i < n; i++) {
        let script = scripts[i]!,
            url = script.url.toLowerCase();

        if (!url.startsWith(base) || url.includes('/node_modules/') || !executed(script)) {
            continue;
        }

        let ranges: number[] = [];

        for (let j = 0, m = script.functions.length; j < m; j++) {
            let list = script.functions[j]!.ranges;

            for (let k = 0, o = list.length; k < o; k++) {
                let range = list[k]!;

                ranges.push(range.startOffset, range.endOffset, range.count);
            }
        }

        coverage[prefix + script.url] = [ranges];
    }

    return coverage;
};


export { CHILDREN, flatten, OUTPUT_ENV, ROOT_ENV };
export type { ScriptCoverage };
