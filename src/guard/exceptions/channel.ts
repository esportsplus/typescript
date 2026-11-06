import * as ts from '../adapter';

import { bodyOf } from '../kernel/ast';
import { locationOf } from '../kernel/ids';
import type { ThrowIndex } from './derive';
import { checkErrorCause, reportMode, walkDiagnostics } from './diagnostics';
import {
    type Env,
    type ExceptionsOverlayEntry,
    type ImportInfo,
    makeEnv,
    originKey,
    type Shared,
    type Unhandled,
} from './env';
import { escapeOf } from './escape';
import { declaredExceptions } from './jsdoc';
import { checkSwallow } from './swallow';
import { bottom, equals, type ExceptionsValue, isEmpty, originsOf, render, subtract, widen } from './value';

import type { Channel, DiagnoseContext, Diagnostic, Summary, TransferContext } from '../kernel/types';


// Exposed for peer channels (resources) that consult exception behavior.
const overlayThrows = (entry: unknown): boolean => {
    let e = (entry ?? {}) as ExceptionsOverlayEntry;
    return (
        (Array.isArray(e.exceptions) && e.exceptions.length > 0) ||
        (Array.isArray(e.exceptionsFromCallbacks) && e.exceptionsFromCallbacks.length > 0)
    );
};

const createExceptionsChannel = (throwIndex: ThrowIndex): Channel<ExceptionsValue> => {
    let unhandledCache: Unhandled | undefined,
        typeCache = new Map<ts.Node, ts.Type | undefined>(),
        importIndex = new Map<ts.SourceFile, Map<string, ImportInfo>>(),
        namedTypeCache = new Map<ts.SourceFile, Map<string, ts.Type | undefined>>(),
        shared: Shared = {
            importsFor: (sf) => {
                let imports = importIndex.get(sf);
                if (imports) {
                    return imports;
                }

                imports = new Map();
                importIndex.set(sf, imports);
                for (let statement of sf.statements) {
                    if (
                        !ts.isImportDeclaration(statement) ||
                        !ts.isStringLiteral(statement.moduleSpecifier) ||
                        !statement.importClause
                    ) {
                        continue;
                    }

                    let specifier = statement.moduleSpecifier.text;
                    if (specifier.startsWith('.') || specifier.startsWith('/')) {
                        continue;
                    }

                    let add = (local: string, exportName: string, isNamespace: boolean): void => {
                        imports.set(local, { exportName, isNamespace, memberName: undefined, specifier });
                    },
                        { name, namedBindings } = statement.importClause;
                    if (name) {
                        add(name.text, 'default', false);
                    }

                    if (namedBindings && ts.isNamedImports(namedBindings)) {
                        for (let element of namedBindings.elements) {
                            add(element.name.text, (element.propertyName ?? element.name).text, false);
                        }
                    }
                    else if (namedBindings && ts.isNamespaceImport(namedBindings)) {
                        add(namedBindings.name.text, '', true);
                    }
                }

                return imports;
            },
            namedTypeAt: (checker, name, location) => {
                let sf = location.getSourceFile(),
                    names = namedTypeCache.get(sf);
                if (!names) {
                    names = new Map();
                    namedTypeCache.set(sf, names);
                }

                if (names.has(name)) {
                    return names.get(name);
                }

                let sym = checker.resolveName(name, ts.SymbolFlags.Type, location, false),
                    type = sym ? checker.getDeclaredTypeOfSymbol(sym) : undefined;
                names.set(name, type);
                return type;
            },
            throwIndex,
            typeAt: (checker, node) => {
                if (typeCache.has(node)) {
                    return typeCache.get(node);
                }

                let type = checker.getTypeAtLocation(node);
                typeCache.set(node, type);
                return type;
            },
        },
        computeUnhandled = (ctx: DiagnoseContext<ExceptionsValue>): Unhandled => {
            if (unhandledCache) {
                return unhandledCache;
            }

            let roots = ctx.roots(),
                origins = new Set<string>();
            for (let r of roots) {
                for (let o of originsOf(ctx.summaryOf(r).value)) {
                    origins.add(originKey(o));
                }
            }

            unhandledCache = { active: roots.length > 0, origins };
            return unhandledCache;
        };

    return {
        bottom,
        diagnose(ctx: DiagnoseContext<ExceptionsValue>): ReadonlyArray<Diagnostic> {
            let out: Diagnostic[] = [];
            let mode = reportMode(ctx);
            let base = makeEnv(ctx, shared, true, mode);
            // Boundary-gated modes also require the throw to reach a root uncaught.
            let env: Env = mode === 'all' ? base : { ...base, unhandled: computeUnhandled(ctx) };
            let body = bodyOf(ctx.fn.node);
            let decl = declaredExceptions(ctx.fn.node, ctx.checker);
            if (decl.declared && body) {
                let excess = subtract(escapeOf(env, body, undefined), new Set(decl.value.types.keys()));
                if (!isEmpty(excess)) {
                    let nn = (ctx.fn.node as { name?: ts.Node }).name;
                    out.push({
                        channel: 'exceptions',
                        location: locationOf(nn ?? ctx.fn.node, ctx.fn.sourceFile),
                        message: `Throws ${render(excess)} but declares only ${render(decl.value)}`,
                        related: [],
                    });
                }
            }

            if (body) {
                checkErrorCause(body, out);
                checkSwallow(env, body, out);
                walkDiagnostics(env, ctx, body, undefined, undefined, out);
            }

            return out;
        },
        equals,
        name: 'exceptions',
        transfer(ctx: TransferContext<ExceptionsValue>): Summary<ExceptionsValue> {
            let env = makeEnv(ctx, shared, false);
            let body = bodyOf(ctx.fn.node);
            let value = body ? escapeOf(env, body, undefined) : bottom();
            // A `@throws` declaration is the checked summary; excess inference is reported in diagnose instead.
            let decl = declaredExceptions(ctx.fn.node, ctx.checker);
            if (decl.declared) {
                value = decl.value;
            }

            return { fromCallbacks: env.fromCallbacks, value };
        },
        widen,
    };
};


export { createExceptionsChannel, overlayThrows };
