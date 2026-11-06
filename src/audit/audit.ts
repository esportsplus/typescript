import { build } from './findings';
import { collect } from './run';
import { inspect } from './static';
import { parseArgs } from 'util';
import { text } from './format';

import cache from '../cache';
import path from 'path';


type Io = {
    cwd: string;
    stderr: { write(text: string): unknown };
    stdout: { write(text: string): unknown };
};

type Result = {
    code: number;
    output: string;
};


const USAGE = `Usage: esportsplus-test-audit [options] [test file filters…]

Ranks tests by how little they add: redundant coverage (measured per test) and static smells.
Reports only; it never deletes a test.

Options:
  --fail-on <score>  exit 1 when any test scores at least <score> (0-100)
  --json             print the report as JSON
  --no-cache         rerun every test file instead of reusing unchanged results
  --root <dir>       project root holding the vitest config (default: cwd)
  --static           skip running the tests; static smells only
  --top <n>          text output: show only the <n> worst tests
  -h, --help         show this help
`;


function threshold(value: string | undefined, name: string): number | null {
    if (value === undefined) {
        return null;
    }

    let number = Number(value);

    if (!Number.isFinite(number) || number < 0) {
        throw new Error(`@esportsplus/typescript: test-audit: --${name} expects a non-negative number, got '${value}'`);
    }

    return number;
}


const run = async (argv: string[], cwd = process.cwd()): Promise<Result> => {
    let { positionals, values } = parseArgs({
            allowNegative: true,
            allowPositionals: true,
            args: argv,
            options: {
                'cache': { default: true, type: 'boolean' },
                'fail-on': { type: 'string' },
                'help': { short: 'h', type: 'boolean' },
                'json': { type: 'boolean' },
                'root': { type: 'string' },
                'static': { type: 'boolean' },
                'top': { type: 'string' }
            }
        }),
        failOn = threshold(values['fail-on'], 'fail-on'),
        top = threshold(values.top, 'top') ?? Infinity;

    if (values.help) {
        return { code: 0, output: USAGE };
    }

    let started = performance.now(),
        root = path.resolve(cwd, values.root ?? '.'),
        dynamic = !values.static,
        collected = await collect({ cache: values.cache ? cache.directory(root, 'test-audit') : null, dynamic, filters: positionals, root }),
        report = build({
            cached: collected.cached,
            cases: inspect(collected.files, root),
            dynamic,
            elapsed: 0,
            executed: collected.executed,
            files: collected.files.length,
            root
        });

    report.summary.elapsed = performance.now() - started;

    return {
        code: failOn !== null && report.findings.some((finding) => finding.score >= failOn) ? 1 : 0,
        output: values.json ? JSON.stringify(report, null, 4) + '\n' : text(report, top)
    };
};

// The bin: prints the report and returns the exit code, 2 for bad arguments or any other error
const main = async (argv: string[], io: Io): Promise<number> => {
    try {
        let { code, output } = await run(argv, io.cwd);

        io.stdout.write(output);

        return code;
    }
    catch (error) {
        io.stderr.write(`${String(error)}\n`);

        return 2;
    }
};


export { main, run };
