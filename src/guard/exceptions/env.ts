import * as ts from '../adapter';

import { constituents, paramSymbols } from '../kernel/ast';
import type { ThrowIndex } from './derive';
import { bottom, type ExceptionOrigin, type ExceptionsValue, join, refOfType, single, top } from './value';

import type { CalleeResolution, FunctionInfo, Summary, TransferContext } from '../kernel/types';


type CallLike = ts.CallExpression | ts.NewExpression;

type ExceptionsOverlayEntry = {
    exceptions?: unknown;
    exceptionsFromCallbacks?: unknown;
};

type ImportInfo = {
    readonly exportName: string;
    readonly isNamespace: boolean;
    readonly memberName: string | undefined;
    readonly specifier: string;
};

type Unhandled = {
    readonly active: boolean;
    readonly origins: ReadonlySet<string>;
};

// Run-wide state shared by every per-function Env.
type Shared = {
    readonly importsFor: (sf: ts.SourceFile) => Map<string, ImportInfo>;
    readonly namedTypeAt: (checker: ts.TypeChecker, name: string, location: ts.Node) => ts.Type | undefined;
    readonly throwIndex: ThrowIndex;
    readonly typeAt: (checker: ts.TypeChecker, node: ts.Node) => ts.Type | undefined;
};

// `typeTable` retains the concrete `ts.Type` behind each key so subtype-based catch discharge can run.
type Env = {
    readonly callCache: Map<CallLike, ExceptionsValue> | undefined;
    readonly checker: ts.TypeChecker;
    readonly escapeCache: Map<ts.Node, Map<ts.Symbol | undefined, ExceptionsValue>> | undefined;
    readonly fn: FunctionInfo;
    readonly fromCallbacks: Set<number>;
    readonly importsFor: (sf: ts.SourceFile) => Map<string, ImportInfo>;
    readonly namedTypeAt: (name: string, location: ts.Node) => ts.Type | undefined;
    readonly paramSymbols: Map<ts.Symbol, number>;
    readonly reportMode: string | undefined;
    readonly resolveCall: (call: CallLike) => CalleeResolution;
    readonly summaryOf: (fn: FunctionInfo) => Summary<ExceptionsValue>;
    readonly throwIndex: ThrowIndex;
    readonly typeAt: (node: ts.Node) => ts.Type | undefined;
    readonly typeTable: Map<string, ts.Type>;
    // Boundary-gated modes only: a call whose origins all miss `origins` is handled by some ancestor.
    readonly unhandled?: Unhandled;
};


const originKey = (o: ExceptionOrigin): string => {
    return `${o.fileName}:${o.pos}`;
};

const makeEnv = (
    ctx: Pick<TransferContext<ExceptionsValue>, 'checker' | 'fn' | 'resolveCall' | 'summaryOf'>,
    shared: Shared,
    cached: boolean,
    reportMode?: string,
): Env => {
    let { checker, fn, resolveCall, summaryOf } = ctx;
    return {
        callCache: cached ? new Map() : undefined,
        checker,
        escapeCache: cached ? new Map() : undefined,
        fn,
        fromCallbacks: new Set(),
        importsFor: shared.importsFor,
        namedTypeAt: (name, location) => shared.namedTypeAt(checker, name, location),
        paramSymbols: paramSymbols(checker, fn.node),
        reportMode,
        resolveCall,
        summaryOf,
        throwIndex: shared.throwIndex,
        typeAt: (node) => shared.typeAt(checker, node),
        typeTable: new Map(),
    };
};

// Retains each constituent's concrete type for later subtype discharge.
const valueOfType = (env: Env, type: ts.Type | undefined): ExceptionsValue => {
    let v = bottom();
    if (!type) {
        return v;
    }

    for (let t of constituents(type)) {
        let r = refOfType(env.checker, t);
        if (r.top) {
            v = join(v, top());
            continue;
        }

        env.typeTable.set(r.key, t);
        v = join(v, single(r.key, r.display));
    }

    return v;
};

const bindingSymOf = (env: Env, cc: ts.CatchClause): ts.Symbol | undefined => {
    let vd = cc.variableDeclaration;
    return vd && ts.isIdentifier(vd.name) ? env.checker.getSymbolAtLocation(vd.name) : undefined;
};

const isBindingRef = (env: Env, expr: ts.Expression, bindSym: ts.Symbol | undefined): boolean => {
    return bindSym !== undefined && ts.isIdentifier(expr) && env.checker.getSymbolAtLocation(expr) === bindSym;
};


export {
    bindingSymOf,
    type CallLike,
    type Env,
    type ExceptionsOverlayEntry,
    type ImportInfo,
    isBindingRef,
    makeEnv,
    originKey,
    type Shared,
    type Unhandled,
    valueOfType,
};
