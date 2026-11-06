import { analyzeProgram } from '~/guard/kernel/analyze';
import { buildProgram } from '~/guard/kernel/program';
import { configFromObject } from '~/guard/kernel/config';
import { createFixtureDir } from '../../cli/fixtures';

import fs from 'node:fs';
import measure from '~/guard/complexity/measure';
import path from 'node:path';

import type { Diagnostic } from '~/guard/kernel/types';
import type { Program } from '~/guard/adapter';


type Project = {
    analyze(guard: Record<string, unknown>): ReadonlyArray<Diagnostic>;
    close(): void;
    readonly dir: string;
    readonly program: Program;
    // Writes a file outside the program (e.g. a coverage report) relative to the project; `null` removes it
    write(relative: string, text: string | null): void;
};

type Scores = {
    cognitive: number;
    cyclomatic: number;
};


let tsconfig = {
    compilerOptions: {
        lib: ['esnext'],
        module: 'esnext',
        moduleResolution: 'bundler',
        noEmit: true,
        skipLibCheck: true,
        strict: false,
        target: 'esnext'
    },
    include: ['src']
};


// One built program per project; tests re-analyze it under different configs instead of rebuilding
const open = (sources: Record<string, string>): Project => {
    let dir = createFixtureDir('.fixture-complexity-'),
        write = (relative: string, text: string | null) => {
            let file = path.join(dir, relative);

            if (text === null) {
                fs.rmSync(file, { force: true });
                return;
            }

            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, text);
        };

    fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify(tsconfig));

    for (let [relative, text] of Object.entries(sources)) {
        write(path.join('src', relative), text);
    }

    let built = buildProgram(path.join(dir, 'tsconfig.json'));

    return {
        analyze: (guard) => analyzeProgram(built.program, built.checker, configFromObject(guard, dir)).diagnostics,
        close: () => {
            built.dispose();
            fs.rmSync(dir, { force: true, recursive: true });
        },
        dir,
        program: built.program,
        write,
    };
};

// Scores by function name; names must be unique across the sources
const scoresOf = (sources: Record<string, string>): Record<string, Scores> => {
    let project = open(sources);

    try {
        let scores: Record<string, Scores> = {};

        for (let { cognitive, cyclomatic, name } of measure.measure(project.program)) {
            if (name in scores) {
                throw new Error(`@esportsplus/typescript: scoresOf: duplicate function name ${name}`);
            }

            scores[name] = { cognitive, cyclomatic };
        }

        return scores;
    }
    finally {
        project.close();
    }
};


export { open, scoresOf };
