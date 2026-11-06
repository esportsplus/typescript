import * as ts from '../adapter';
import checkers from '../checker';

import { type CallLike, forEachOwnNode, isCallLike, isInitializer } from './ast';
import { acquireAt, diagnoseAcquire, diagnoseClassFields } from './diagnostics';
import { computeOwnership } from './discharge';
import { type Env, makeEnv, prefetchOperands } from './env';
import { bodyOf } from '../kernel/ast';
import { bottom, equals, fromParams, type ResourcesValue, widen } from './value';

import type { Channel, Diagnostic, PrepareContext } from '../kernel/types';


// With the `exceptions` peer disabled its summaries are absent, so app calls count as non-throwing
// and only overlay throwers and (pessimist) unresolved callees remain bypass paths.
const createResourcesChannel = (
    // Silent by default; callers measuring the v1 tracking noise floor inject a logger.
    onDegrade: (message: string) => void = () => {},
): Channel<ResourcesValue> => {
    let prefetched = new Set<ts.SourceFile>(),
        disposable: Env['disposable'] = [new Map(), new Map()];

    return {
        bottom,
        dependsOn: ['exceptions'],
        diagnose(ctx) {
            let env = makeEnv(ctx, onDegrade, false, disposable),
                out: Diagnostic[] = [];

            diagnoseClassFields(env, out);

            let body = bodyOf(ctx.fn.node);

            if (body) {
                forEachOwnNode(body, (n) => {
                    if (isCallLike(n)) {
                        let acq = acquireAt(env, n);

                        if (acq) {
                            diagnoseAcquire(env, n, acq, out);
                        }
                    }
                });
            }

            return out;
        },
        equals,
        name: 'resources',
        // Batch the member lookups of every bound call's type, which acquireAt reads to tell a Disposable.
        prepare(ctx: PrepareContext): void {
            let calls: CallLike[] = [];

            for (let fn of ctx.fns) {
                let body = bodyOf(fn.node);

                if (body) {
                    forEachOwnNode(body, (n) => {
                        if (isCallLike(n) && isInitializer(n)) {
                            calls.push(n);
                        }
                    });
                }
            }

            if (calls.length === 0) {
                return;
            }

            let seen = new Set<number>(),
                types: [ts.Type][] = [];

            for (let type of ctx.checker.getTypeAtLocation(calls)) {
                if (type && !seen.has(type.id) && !disposable[1].has(type.id)) {
                    seen.add(type.id);
                    types.push([type]);
                }
            }

            checkers.batch(ctx.checker, 'getPropertiesOfType', types);
        },
        transfer(ctx) {
            if (!prefetched.has(ctx.fn.sourceFile)) {
                prefetched.add(ctx.fn.sourceFile);
                prefetchOperands(ctx.checker, ctx.fn.sourceFile);
            }

            return {
                fromCallbacks: new Set(),
                value: fromParams(computeOwnership(makeEnv(ctx, onDegrade, true, disposable))),
            };
        },
        widen,
    };
};


export { createResourcesChannel };
