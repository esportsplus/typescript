import { afterEach, beforeEach } from 'vitest';
import { CHILDREN, flatten, OUTPUT_ENV, ROOT_ENV } from './v8';
import { Session } from 'inspector/promises';
import { threadId } from 'worker_threads';

import fs from 'fs';
import path from 'path';


const KEY = Symbol.for('@esportsplus/typescript/test-audit');

const SELF = import.meta.url.toLowerCase();


// A worker that runs several files (`isolate: false`) loads this once per file; one session serves all
async function connect(): Promise<Session> {
    let existing: unknown = Reflect.get(globalThis, KEY);

    if (existing instanceof Session) {
        return existing;
    }

    let session = new Session();

    session.connect();
    await session.post('Profiler.enable');
    await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
    Reflect.set(globalThis, KEY, session);

    return session;
}


let output = process.env[OUTPUT_ENV]!,
    previous: string | undefined,
    root = process.env[ROOT_ENV]!,
    session = await connect();


// Taking coverage resets V8's counters, so each test reads only what ran since the reset before it:
// its own body and its `beforeEach`/`afterEach` hooks. A subprocess the test spawns writes its coverage
// into the test's own directory through the inherited `NODE_V8_COVERAGE`.
beforeEach(async (context) => {
    previous = process.env.NODE_V8_COVERAGE;
    process.env.NODE_V8_COVERAGE = path.join(output, CHILDREN, context.task.id);
    await session.post('Profiler.takePreciseCoverage');
});

afterEach(async (context) => {
    let { result } = await session.post('Profiler.takePreciseCoverage');

    if (previous === undefined) {
        delete process.env.NODE_V8_COVERAGE;
    }
    else {
        process.env.NODE_V8_COVERAGE = previous;
    }

    let scripts = flatten(result, root);

    // This hook's own start runs inside the window it measures
    for (let url of Object.keys(scripts)) {
        if (url.toLowerCase() === SELF) {
            delete scripts[url];
        }
    }

    fs.appendFileSync(path.join(output, `${process.pid}-${threadId}.jsonl`), JSON.stringify({ id: context.task.id, scripts }) + '\n');
});
