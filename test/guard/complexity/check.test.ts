import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { open } from './fixture';
import { configFromObject } from '~/guard/kernel/config';


let project: ReturnType<typeof open>;


// A function of `n` sequential ifs scores exactly `n`
function ifs(name: string, n: number): string {
    return `export function ${name}(a: number) {\n${'    if (a) {\n        a--;\n    }\n'.repeat(n)}}\n`;
}


beforeAll(() => {
    project = open({ 'a.ts': ifs('flat', 21) + ifs('deep', 22) });
});

afterAll(() => {
    project.close();
});


describe('complexity — threshold', () => {
    it('reports a function above the default max of 21, naming it and its score', () => {
        let diags = project.analyze({ complexity: {} });

        expect(diags).toHaveLength(1);
        expect(diags[0]!.channel).toBe('complexity');
        expect(diags[0]!.message).toMatch(/^function deep has a cognitive complexity of 22; the max is 21/);
        expect(diags[0]!.location.line).toBe(66);
    });

    it('reads the max from `cognitive`', () => {
        expect(project.analyze({ complexity: { cognitive: 20 } }).map((d) => d.message.split(' ')[1])).toEqual(['flat', 'deep']);
        expect(project.analyze({ complexity: { cognitive: 22 } })).toEqual([]);
    });

    it('is off unless configured', () => {
        expect(project.analyze({})).toEqual([]);
    });
});

describe('complexity — config', () => {
    it('accepts the documented options', () => {
        let config = configFromObject({ complexity: { cognitive: 15 }, crap: { coverage: 'c.json', max: 30 } }, '/');

        expect(config.channels['complexity']!.options).toEqual({ cognitive: 15 });
        expect(config.channels['crap']!.options).toEqual({ coverage: 'c.json', max: 30 });
    });

    it('rejects invalid values and unknown options', () => {
        expect(() => configFromObject({ complexity: { cognitive: -1 } }, '/')).toThrow(/complexity\.cognitive must be a non-negative integer/);
        expect(() => configFromObject({ complexity: { cognitive: 1.5 } }, '/')).toThrow(/complexity\.cognitive/);
        expect(() => configFromObject({ complexity: { max: 3 } }, '/')).toThrow(/complexity\.max is not a supported option/);
        expect(() => configFromObject({ crap: { max: '24' } }, '/')).toThrow(/crap\.max must be a non-negative number/);
        expect(() => configFromObject({ crap: { coverage: '' } }, '/')).toThrow(/crap\.coverage must be a non-empty path/);
    });
});
