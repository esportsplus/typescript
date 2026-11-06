import { afterEach, beforeEach } from 'vitest';
import { connect, install } from './collector';
import { OUTPUT_ENV, ROOT_ENV } from './v8';
import { Session } from 'inspector/promises';
import { threadId } from 'worker_threads';

import path from 'path';

import type { Take } from './collector';


// The vitest setup file each audited worker loads: binds the collector to vitest's hooks and to this
// worker's V8 inspector; the logic lives in `collector`, tested in-process
async function open(): Promise<Take> {
    let session = new Session();

    session.connect();
    await session.post('Profiler.enable');
    await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });

    return async () => (await session.post('Profiler.takePreciseCoverage')).result;
}


let output = process.env[OUTPUT_ENV]!;


install({ afterEach, beforeEach }, await connect(globalThis, open), {
    env: process.env,
    file: path.join(output, `${process.pid}-${threadId}.jsonl`),
    output,
    root: process.env[ROOT_ENV]!
});
