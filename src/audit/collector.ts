import { CHILDREN, flatten } from './v8';

import fs from 'fs';
import path from 'path';

import type { ScriptCoverage } from './v8';


type Context = {
    task: { id: string };
};

type Hook = (fn: (context: Context) => Promise<void>) => void;

type Options = {
    env: Record<string, string | undefined>;
    // The jsonl file this worker appends one line per test to
    file: string;
    output: string;
    root: string;
};

type Registry = {
    esportsplusTestAudit?: Promise<Take>;
};

// Takes the coverage since the last take, resetting V8's counters
type Take = () => Promise<ReadonlyArray<ScriptCoverage>>;


declare global {
    var esportsplusTestAudit: Promise<Take> | undefined;
}


// A worker that runs several files (`isolate: false`) loads the setup file once per file; one session serves all
const connect = (registry: Registry, open: () => Promise<Take>): Promise<Take> => {
    return registry.esportsplusTestAudit ??= open();
};

// Taking coverage resets V8's counters, so each test reads only what ran since the take before it:
// its own body and its `beforeEach`/`afterEach` hooks. A subprocess the test spawns writes its coverage
// into the test's own directory through the inherited `NODE_V8_COVERAGE`.
const install = (hooks: { afterEach: Hook; beforeEach: Hook }, take: Take, options: Options): void => {
    let { env, file, output, root } = options,
        previous: string | undefined;

    hooks.beforeEach(async (context) => {
        previous = env.NODE_V8_COVERAGE;
        env.NODE_V8_COVERAGE = path.join(output, CHILDREN, context.task.id);
        await take();
    });

    hooks.afterEach(async (context) => {
        let scripts = flatten(await take(), root);

        if (previous === undefined) {
            delete env.NODE_V8_COVERAGE;
        }
        else {
            env.NODE_V8_COVERAGE = previous;
        }

        fs.appendFileSync(file, JSON.stringify({ id: context.task.id, scripts }) + '\n');
    });
};


export { connect, install };
export type { Take };
