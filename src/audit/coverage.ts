import type { Coverage } from './types';


type Candidate = {
    gain: number;
    index: number;
};

type Contribution = {
    covered: number;
    dropped: boolean;
    unique: number;
};

type Measured = {
    duration: number;
    id: string;
    scripts: Coverage;
};

type Unit = {
    end: number;
    index: number;
    start: number;
};


// Durations below this many ms are timer and scheduling noise, so they cost the same and the cover
// keeps the same test on every run; also keeps a zero-duration test from dividing its gain by zero
const NOISE = 10;


function byExtent(a: { end: number; start: number }, b: { end: number; start: number }): number {
    return (a.start - b.start) || (b.end - a.end);
}

// Each test's covered units: a unit counts as covered when the innermost range one of the test's
// processes reported around it ran. V8 reports a block only where its count differs from the enclosing
// one, so one test reports a branch that another, running it as often as its function, folds into it.
function covered(tests: ReadonlyArray<Measured>, universe: Map<string, Unit[]>): Uint32Array[] {
    let sets: Uint32Array[] = [];

    for (let i = 0, n = tests.length; i < n; i++) {
        let indices = new Set<number>();

        for (let [script, processes] of Object.entries(tests[i]!.scripts)) {
            for (let j = 0, m = processes.length; j < m; j++) {
                sweep(universe.get(script)!, processes[j]!, indices);
            }
        }

        sets.push(Uint32Array.from(indices));
    }

    return sets;
}

// Lazy greedy weighted set cover: a candidate's gain only shrinks as others are kept, so a stale
// gain is an upper bound and only the best candidate needs recounting
function cover(sets: ReadonlyArray<Uint32Array>, costs: ReadonlyArray<number>, ids: ReadonlyArray<string>, size: number): boolean[] {
    let done = new Uint8Array(size),
        keep = sets.map(() => false),
        queue: Candidate[] = sets.map((set, index) => ({ gain: set.length, index })),
        rank = (a: Candidate, b: Candidate): number =>
            (a.gain / costs[a.index]!) - (b.gain / costs[b.index]!) || ids[b.index]!.localeCompare(ids[a.index]!);

    queue.sort(rank);

    while (queue.length > 0) {
        let candidate = queue.pop()!;

        candidate.gain = gain(sets[candidate.index]!, done);

        if (candidate.gain === 0) {
            continue;
        }

        if (queue.length > 0 && rank(candidate, queue.at(-1)!) < 0) {
            queue.splice(insertion(queue, candidate, rank), 0, candidate);
            continue;
        }

        keep[candidate.index] = true;

        for (let unit of sets[candidate.index]!) {
            done[unit] = 1;
        }
    }

    return keep;
}

function gain(set: Uint32Array, done: Uint8Array): number {
    let count = 0;

    for (let i = 0, n = set.length; i < n; i++) {
        if (done[set[i]!] === 0) {
            count++;
        }
    }

    return count;
}

function insertion(queue: Candidate[], candidate: Candidate, rank: (a: Candidate, b: Candidate) => number): number {
    let high = queue.length,
        low = 0;

    while (low < high) {
        let middle = (low + high) >>> 1;

        if (rank(queue[middle]!, candidate) < 0) {
            low = middle + 1;
        }
        else {
            high = middle;
        }
    }

    return low;
}

// Adds the ranges not seen yet as units numbered from `size`; returns the next free number
function register(units: Map<string, Unit>, ranges: ReadonlyArray<number>, size: number): number {
    for (let k = 0, m = ranges.length; k < m; k += 3) {
        let key = `${ranges[k]}:${ranges[k + 1]}`;

        if (!units.has(key)) {
            units.set(key, { end: ranges[k + 1]!, index: size++, start: ranges[k]! });
        }
    }

    return size;
}

function sorted(ranges: ReadonlyArray<number>): number[] {
    let order: number[] = [];

    for (let i = 0, n = ranges.length; i < n; i += 3) {
        order.push(i);
    }

    return order.sort((a, b) => (ranges[a]! - ranges[b]!) || (ranges[b + 1]! - ranges[a + 1]!));
}

// V8 ranges nest, so a stack of the open ranges around the current unit holds its innermost one on top
function sweep(units: ReadonlyArray<Unit>, ranges: ReadonlyArray<number>, out: Set<number>): void {
    let j = 0,
        order = sorted(ranges),
        stack: number[] = [];

    for (let i = 0, n = units.length; i < n; i++) {
        let unit = units[i]!;

        for (let m = order.length; j < m; j++) {
            let k = order[j]!,
                start = ranges[k]!;

            if (start > unit.start || (start === unit.start && ranges[k + 1]! < unit.end)) {
                break;
            }

            while (stack.length > 0 && ranges[stack.at(-1)! + 1]! <= start) {
                stack.pop();
            }

            stack.push(k);
        }

        while (stack.length > 0 && ranges[stack.at(-1)! + 1]! < unit.end) {
            stack.pop();
        }

        if (stack.length > 0 && ranges[stack.at(-1)! + 2]! > 0) {
            out.add(unit.index);
        }
    }
}

// Every range any test reported, per script, as one unit: a function, a branch, or the code after an early exit
function unitsOf(tests: ReadonlyArray<Measured>): { size: number; universe: Map<string, Unit[]> } {
    let keys = new Map<string, Map<string, Unit>>(),
        size = 0,
        universe = new Map<string, Unit[]>();

    for (let i = 0, n = tests.length; i < n; i++) {
        for (let [script, processes] of Object.entries(tests[i]!.scripts)) {
            let units = keys.get(script);

            if (!units) {
                units = new Map();
                keys.set(script, units);
            }

            for (let ranges of processes) {
                size = register(units, ranges, size);
            }
        }
    }

    for (let [script, units] of keys) {
        universe.set(script, [...units.values()].sort(byExtent));
    }

    return { size, universe };
}


// What each test adds: the units it covers, those no other test covers, and whether a minimal
// runtime-weighted cover of every covered unit leaves it out
const contributions = (tests: ReadonlyArray<Measured>): { contributions: Map<string, Contribution>; units: number } => {
    let { size, universe } = unitsOf(tests),
        sets = covered(tests, universe),
        counts = new Uint32Array(size),
        result = new Map<string, Contribution>(),
        total = 0;

    for (let i = 0, n = sets.length; i < n; i++) {
        for (let unit of sets[i]!) {
            if (counts[unit]++ === 0) {
                total++;
            }
        }
    }

    let keep = cover(sets, tests.map((test) => Math.max(test.duration, NOISE)), tests.map((test) => test.id), size);

    for (let i = 0, n = tests.length; i < n; i++) {
        let set = sets[i]!,
            unique = 0;

        for (let j = 0, m = set.length; j < m; j++) {
            if (counts[set[j]!] === 1) {
                unique++;
            }
        }

        result.set(tests[i]!.id, { covered: set.length, dropped: !keep[i], unique });
    }

    return { contributions: result, units: total };
};


export { contributions };
export type { Contribution };
