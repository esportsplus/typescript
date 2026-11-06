import type { Warning } from '../../types';

import { normalize } from './state';


// The part of Rollup's transform context used here; any other `this` (the hook called directly) reports nothing
type Reporter = {
    warn?(log: { id: string; loc?: { column: number; file: string; line: number }; message: string }): void;
};


// Reports a compile's warnings, at their line and column in the code the host was given (columns
// 1-based in the message, which is all Vite's build log prints, 0-based in `loc` as Rollup's are)
const report = (context: unknown, code: string, id: string, warnings: Warning[]): void => {
    let reporter = (context ?? {}) as Reporter;

    if (warnings.length === 0 || typeof reporter.warn !== 'function') {
        return;
    }

    let file = normalize(id);

    for (let i = 0, n = warnings.length; i < n; i++) {
        let { message, position } = warnings[i];

        if (position === undefined) {
            reporter.warn({ id: file, message });
            continue;
        }

        let line = 1,
            start = 0;

        for (let at = code.indexOf('\n'); at !== -1 && at < position; at = code.indexOf('\n', at + 1)) {
            line++;
            start = at + 1;
        }

        reporter.warn({
            id: file,
            loc: { column: position - start, file, line },
            message: `${file}:${line}:${position - start + 1} ${message}`
        });
    }
};


export { report };
