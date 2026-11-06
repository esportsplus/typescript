import measure from './measure';

import type { Diagnostic } from '../kernel/types';
import type { Measure } from './measure';


const COGNITIVE = 21;


const check = (measures: ReadonlyArray<Measure>, options: unknown): Diagnostic[] => {
    let diagnostics: Diagnostic[] = [],
        max = ((options ?? {}) as { cognitive?: number }).cognitive ?? COGNITIVE;

    for (let i = 0, n = measures.length; i < n; i++) {
        let { cognitive, name, node, sourceFile } = measures[i]!;

        if (cognitive <= max) {
            continue;
        }

        diagnostics.push({
            channel: 'complexity',
            location: measure.anchorOf(node, sourceFile),
            message: `function ${name} has a cognitive complexity of ${cognitive}; the max is ${max}. Split it or flatten its nesting.`,
            related: [],
        });
    }

    return diagnostics;
};


export default { check };
