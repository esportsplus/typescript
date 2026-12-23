import sourcemap from '~/compiler/sourcemap';


// Every original position a map's `mappings` name, in order, as absolute lines and columns
const originals = (mappings: string): { column: number; line: number }[] => {
    let column = 0,
        decoded = sourcemap.decode(mappings),
        line = 0,
        out: { column: number; line: number }[] = [];

    for (let i = 0, n = decoded.length; i < n; i++) {
        for (let j = 0, m = decoded[i].length; j < m; j++) {
            let values = decoded[i][j];

            if (values.length >= 4) {
                line += values[2];
                column += values[3];
                out.push({ column, line });
            }
        }
    }

    return out;
};


export { originals };
