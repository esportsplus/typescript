import * as ts from '../adapter';
import checkers from '../checker';

import { hasModifier, unwrap } from './ast';
import { isFunctionLike, makeFunctionInfo } from './ids';
import type {
    CalleeResolution,
    CallGraph,
    FunctionInfo,
    FunctionLike,
    OverlaySet,
} from './types';


// Channel-independent facts about one call site, computed once and cached. The
// per-channel overlay lookup is layered on top in `resolveCall`.
type CallCore  = {
    readonly symbol: ts.Symbol | undefined;
    readonly targets: ReadonlyArray<FunctionInfo>;
    readonly functionArgs: () => ReadonlyMap<number, ReadonlyArray<FunctionInfo>>;
    // Callee cannot be pinned to a declaration: `any`, an untracked function
    // value (a parameter/variable holding a function), or an abstract method.
    readonly unresolved: boolean;
};


// An expression that can name a function declared elsewhere
function isFunctionReference(node: ts.Node): boolean {
    return ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}


const buildCallGraph = (
    program: ts.Program,
    checker: ts.TypeChecker,
    overlays: OverlaySet,
): CallGraph => {
    let entryFiles = ts.getEntrySourceFiles(program),
        analyzableFiles = new Set(entryFiles),
        reached = new Map<FunctionLike, FunctionInfo>(),
        worklist: FunctionInfo[] = [],
        coreCache = new Map<ts.CallExpression | ts.NewExpression, CallCore>(),
        resolutionCache = new Map<ts.CallExpression | ts.NewExpression, Map<string, CalleeResolution>>(),
        callsCache = new Map<
            string,
            ReadonlyArray<ts.CallExpression | ts.NewExpression>
        >(),
        calleesCache = new Map<string, ReadonlyArray<FunctionInfo>>(),
        dependenciesCache = new Map<string, ReadonlyArray<FunctionInfo>>();

    // --- interning ----------------------------------------------------------

    function isAnalyzable(node: FunctionLike): boolean {
        let sf = node.getSourceFile();
        return analyzableFiles.has(sf) && (node as { body?: ts.Node }).body != null;
    }

    function intern(node: FunctionLike): FunctionInfo | undefined {
        if (!isAnalyzable(node)) {
            return undefined;
        }

        let existing = reached.get(node);
        if (existing) {
            return existing;
        }

        let info = makeFunctionInfo(node, node.getSourceFile());
        reached.set(node, info);
        worklist.push(info);
        return info;
    }

    // --- symbol / declaration resolution ------------------------------------

    function calleeSymbol(
        call: ts.CallExpression | ts.NewExpression,
    ): ts.Symbol | undefined {
        let sym = checker.getSymbolAtLocation(call.expression);
        // Follow `import { f } from "..."` aliases to the real declaration; call
        // resolution keys on declaration identity, never on names.
        if (sym && sym.flags & ts.SymbolFlags.Alias) {
            sym = checker.getAliasedSymbol(sym);
        }

        return sym;
    }

    // Function-like declarations a symbol can stand for: plain functions/methods,
    // `const f = () => {}` initializers, and (for `new`) class constructors.
    function functionLikesFromSymbol(
        sym: ts.Symbol,
        isNew: boolean,
    ): ReadonlyArray<FunctionLike> {
        let out: FunctionLike[] = [];
        for (let decl of ts.symbolDeclarations(sym)) {
            if (isFunctionLike(decl)) {
                out.push(decl);
                continue;
            }

            if (
                ts.isVariableDeclaration(decl) &&
                decl.initializer &&
                isFunctionLike(decl.initializer)
            ) {
                out.push(decl.initializer);
                continue;
            }

            if (isNew && ts.isClassLike(decl)) {
                let members =
                    (decl as { members?: readonly ts.Node[] }).members ?? [];
                for (let member of members) {
                    if (ts.isConstructorDeclaration(member)) {
                        out.push(member);
                    }
                }
            }
        }

        return out;
    }

    function argExpressions(
        call: ts.CallExpression | ts.NewExpression,
    ): ReadonlyArray<ts.Expression> {
        return call.arguments ? Array.from(call.arguments) : [];
    }

    function computeCore(call: ts.CallExpression | ts.NewExpression): CallCore {
        let isNew = ts.isNewExpression(call),
            sym = calleeSymbol(call),
            functionArgs: Map<number, ReadonlyArray<FunctionInfo>> | undefined,
            resolveFunctionArgs = (): ReadonlyMap<number, ReadonlyArray<FunctionInfo>> => {
                if (functionArgs) {
                    return functionArgs;
                }

                let resolved = new Map<number, ReadonlyArray<FunctionInfo>>();

                functionArgs = resolved;
                argExpressions(call).forEach((arg, index) => {
                    let infos = resolveFunctionValue(arg);

                    if (infos.length > 0) {
                        resolved.set(index, infos);
                    }
                });

                return functionArgs;
            };

        if (!sym) {
            // No symbol: the callee flows through `any` or an untracked value.
            return {
                functionArgs: resolveFunctionArgs,
                symbol: undefined,
                targets: [],
                unresolved: true,
            };
        }

        let fns = functionLikesFromSymbol(sym, isNew),
            seen = new Set<string>(),
            targets: FunctionInfo[] = [];
        for (let fn of fns) {
            let info = intern(fn);
            if (info && !seen.has(info.id)) {
                seen.add(info.id);
                targets.push(info);
            }
        }

        if (targets.length > 0) {
            return { functionArgs: resolveFunctionArgs, symbol: sym, targets, unresolved: false };
        }

        if (fns.length === 0) {
            // Symbol resolves to a non-function (parameter/variable holding a
            // function) — an untracked function value.
            return { functionArgs: resolveFunctionArgs, symbol: sym, targets: [], unresolved: true };
        }

        if (fns.some((fn) => hasModifier(fn, ts.SyntaxKind.AbstractKeyword))) {
            // Abstract/overridable with no single implementation.
            return { functionArgs: resolveFunctionArgs, symbol: sym, targets: [], unresolved: true };
        }

        // Real declaration, no analyzable body: an external/lib leaf.
        return { functionArgs: resolveFunctionArgs, symbol: sym, targets: [], unresolved: false };
    }

    function getCore(call: ts.CallExpression | ts.NewExpression): CallCore {
        let core = coreCache.get(call);
        if (!core) {
            core = computeCore(call);
            coreCache.set(call, core);
        }

        return core;
    }

    // --- function-value resolution ------------------------------------------

    function resolveFunctionValue(
        expr: ts.Expression,
    ): ReadonlyArray<FunctionInfo> {
        let e = unwrap(expr, { assertions: true });
        if (isFunctionLike(e)) {
            let info = intern(e);
            return info ? [info] : [];
        }

        if (isFunctionReference(e)) {
            let sym = checker.getSymbolAtLocation(e);
            if (sym && sym.flags & ts.SymbolFlags.Alias) {
                sym = checker.getAliasedSymbol(sym);
            }

            if (!sym) {
                return [];
            }

            let seen = new Set<string>(),
                out: FunctionInfo[] = [];
            for (let fn of functionLikesFromSymbol(sym, false)) {
                let info = intern(fn);
                if (info && !seen.has(info.id)) {
                    seen.add(info.id);
                    out.push(info);
                }
            }

            return out;
        }

        return [];
    }

    // --- body walking -------------------------------------------------------

    // Calls made directly in `fn`'s own body — never descends into nested
    // function bodies, which are their own graph nodes analyzed separately.
    function callsIn(
        fn: FunctionInfo,
    ): ReadonlyArray<ts.CallExpression | ts.NewExpression> {
        let cached = callsCache.get(fn.id);
        if (cached) {
            return cached;
        }

        let calls: (ts.CallExpression | ts.NewExpression)[] = [],
            visit = (node: ts.Node): void => {
                if (node !== fn.node && isFunctionLike(node)) {
                    return;
                }

                if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
                    calls.push(node);
                }

                ts.forEachChild(node, visit);
            },
            body = (fn.node as { body?: ts.Node }).body;
        if (body) {
            visit(body);
        }

        // Parameter default initializers execute in this function's frame.
        for (let param of fn.node.parameters) {
            if (param.initializer) {
                visit(param.initializer);
            }
        }

        callsCache.set(fn.id, calls);
        return calls;
    }

    // --- entry discovery ----------------------------------------------------

    // Every function-like node in a file, nested ones included — the roots for
    // whole-project mode, where each function is analyzed and reported on directly.
    function allFunctionLikesIn(sf: ts.SourceFile): FunctionLike[] {
        let out: FunctionLike[] = [],
            visit = (node: ts.Node): void => {
                if (
                    isFunctionLike(node) &&
                    (!ts.isFunctionDeclaration(node) || node.body)
                ) {
                    out.push(node);
                }

                ts.forEachChild(node, visit);
            };

        ts.forEachChild(sf, visit);
        return out;
    }

    // --- prefetch -----------------------------------------------------------

    // Identifier binding names a parameter declares, destructured object
    // properties included (the async channel types each one).
    function bindingIdentifiers(name: ts.BindingName, out: ts.Node[]): void {
        if (ts.isIdentifier(name)) {
            out.push(name);
            return;
        }

        if (ts.isObjectBindingPattern(name)) {
            for (let el of name.elements) {
                if (el.name) {
                    bindingIdentifiers(el.name, out);
                }
            }
        }
    }

    // Every checker query is a synchronous round-trip to tsgo. Ask the questions the
    // graph and channels will ask about every function in three batches; the
    // memoized checker then answers each later single query from its cache. The
    // answers are the same as asking one node at a time.
    function prefetch(fns: ReadonlyArray<FunctionInfo>): void {
        let callees: ts.Node[] = [],
            symbols: ts.Node[] = [],
            types: ts.Node[] = [],
            values: ts.Node[] = [];
        for (let fn of fns) {
            if (!hasModifier(fn.node, ts.SyntaxKind.AsyncKeyword)) {
                types.push(fn.node);
            }

            // The async channel counts a declaration's symbol declarations to
            // rule out overloads before reading its return type off syntax.
            if (
                (ts.isFunctionDeclaration(fn.node) || ts.isMethodDeclaration(fn.node)) &&
                fn.node.name &&
                !ts.isComputedPropertyName(fn.node.name)
            ) {
                symbols.push(fn.node.name);
            }

            for (let param of fn.node.parameters) {
                if (ts.isIdentifier(param.name)) {
                    symbols.push(param.name);
                }

                bindingIdentifiers(param.name, types);
            }

            for (let call of callsIn(fn)) {
                callees.push(call.expression);
                types.push(call);

                for (let arg of argExpressions(call)) {
                    let value = unwrap(arg, { assertions: true });

                    if (isFunctionReference(value)) {
                        values.push(value);
                    }
                }
            }
        }

        let followed = [...callees, ...values];

        if (followed.length + symbols.length > 0) {
            let resolved = checker.getSymbolAtLocation([...followed, ...symbols]),
                aliases: [ts.Symbol][] = [];
            for (let i = 0; i < followed.length; i++) {
                let sym = resolved[i];
                if (sym && sym.flags & ts.SymbolFlags.Alias) {
                    aliases.push([sym]);
                }
            }

            if (aliases.length > 0) {
                checkers.batch(checker, 'getAliasedSymbol', aliases);
            }
        }

        if (types.length > 0) {
            checker.getTypeAtLocation(types);
        }
    }

    // --- build --------------------------------------------------------------

    // Whole-project analysis: every function of every entry file is an entry, so
    // any uncaught effect is reported wherever it is.
    for (let sf of entryFiles) {
        for (let node of allFunctionLikesIn(sf)) {
            intern(node);
        }
    }

    prefetch(worklist);

    for (let workIndex = 0; workIndex < worklist.length; workIndex++) {
        let fn = worklist[workIndex];
        for (let call of callsIn(fn)) {
            // getCore reaches the callee targets and any function-valued arguments.
            getCore(call);
        }
    }

    let reachedList: ReadonlyArray<FunctionInfo> = Array.from(
        reached.values(),
    );

    // --- public interface ---------------------------------------------------

    function resolveCall(
        call: ts.CallExpression | ts.NewExpression,
        channel: string,
    ): CalleeResolution {
        let cached = resolutionCache.get(call)?.get(channel);

        if (cached) {
            return cached;
        }

        let core = getCore(call),
            result: CalleeResolution;

        if (core.targets.length > 0) {
            result = {
                get functionArgs() { return core.functionArgs(); },
                overlay: undefined,
                targets: core.targets,
                unresolved: false,
            };
        }
        else {
            let overlay = core.symbol
                ? overlays.lookup(core.symbol, channel)
                : undefined;

            result = overlay ? {
                get functionArgs() { return core.functionArgs(); },
                overlay,
                targets: [],
                unresolved: false,
            } : {
                get functionArgs() { return core.functionArgs(); },
                overlay: undefined,
                targets: [],
                unresolved: core.unresolved,
            };
        }

        let resolutions = resolutionCache.get(call);

        if (!resolutions) {
            resolutions = new Map();
            resolutionCache.set(call, resolutions);
        }

        resolutions.set(channel, result);

        return result;
    }

    function calleesOf(fn: FunctionInfo): ReadonlyArray<FunctionInfo> {
        let cached = calleesCache.get(fn.id);
        if (cached) {
            return cached;
        }

        let seen = new Set<string>(),
            out: FunctionInfo[] = [];
        for (let call of callsIn(fn)) {
            for (let target of getCore(call).targets) {
                if (reached.has(target.node) && !seen.has(target.id)) {
                    seen.add(target.id);
                    out.push(target);
                }
            }
        }

        calleesCache.set(fn.id, out);
        return out;
    }

    function dependenciesOf(fn: FunctionInfo): ReadonlyArray<FunctionInfo> {
        let cached = dependenciesCache.get(fn.id);
        if (cached) {
            return cached;
        }

        let out = [...calleesOf(fn)],
            seen = new Set(out.map((callee) => callee.id));
        for (let call of callsIn(fn)) {
            for (let infos of getCore(call).functionArgs().values()) {
                for (let info of infos) {
                    if (reached.has(info.node) && !seen.has(info.id)) {
                        seen.add(info.id);
                        out.push(info);
                    }
                }
            }
        }

        dependenciesCache.set(fn.id, out);
        return out;
    }

    return {
        calleesOf,
        dependenciesOf,
        reachedFunctions() {
            return reachedList;
        },
        resolveCall,
    };
};


export { buildCallGraph };
