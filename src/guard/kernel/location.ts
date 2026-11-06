import type { SourceLocation } from './types';


// The location of [pos, end) in `fileName`, whose lines start at `starts` (`computeLineStarts`)
const at = (fileName: string, starts: ReadonlyArray<number>, pos: number, end: number): SourceLocation => {
    let line = lineOf(starts, pos);

    return { column: pos - starts[line]! + 1, end, fileName, line: line + 1, pos };
};

// The 0-based line holding `pos`
const lineOf = (starts: ReadonlyArray<number>, pos: number): number => {
    let high = starts.length - 1,
        low = 0;

    while (low < high) {
        let mid = (low + high + 1) >> 1;

        if (starts[mid]! <= pos) {
            low = mid;
        }
        else {
            high = mid - 1;
        }
    }

    return low;
};


export default { at, lineOf };
