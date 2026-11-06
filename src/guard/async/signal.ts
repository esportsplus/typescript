import { constituents } from '../kernel/ast';

import * as ts from '../adapter';

import type { FunctionLike } from '../kernel/types';


// Binding name -> whether it may be undefined (an optional `signal?: AbortSignal`).
type HeldSignals = ReadonlyMap<string, boolean>;


// Name-based: a forwarded signal is passed by its binding name at the call site.
function collectSignalNames(checker: ts.TypeChecker, name: ts.BindingName, out: Map<string, boolean>): void {
    if (ts.isIdentifier(name)) {
        let type = checker.getTypeAtLocation(name);

        if (isAbortSignalType(type)) {
            out.set(name.text, constituents(type).some((c) => (c.flags & ts.TypeFlags.Undefined) !== 0));
        }

        return;
    }

    if (ts.isObjectBindingPattern(name)) {
        for (let el of name.elements) {
            if (el.name) {
                collectSignalNames(checker, el.name, out);
            }
        }
    }
}


// The binding names a function's parameters carry that are typed `AbortSignal`, including
// destructured option properties (`{ signal }: { signal: AbortSignal }`).
const heldSignalNames = (checker: ts.TypeChecker, node: FunctionLike): HeldSignals => {
    let out = new Map<string, boolean>(),
        params = (node as { parameters?: ReadonlyArray<ts.ParameterDeclaration> }).parameters ?? [];

    for (let i = 0, n = params.length; i < n; i++) {
        collectSignalNames(checker, params[i].name, out);
    }

    return out;
};

const isAbortSignalType = (type: ts.Type | undefined): boolean => {
    if (!type) {
        return false;
    }

    for (let c of constituents(type)) {
        let sym = c.getSymbol() ?? c.getAliasSymbol();

        if (sym && sym.name === 'AbortSignal') {
            return true;
        }
    }

    return false;
};


export type { HeldSignals };
export { heldSignalNames, isAbortSignalType };
