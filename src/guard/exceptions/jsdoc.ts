import * as ts from '../adapter';

import type { FunctionLike } from '../kernel/types';
import {
    bottom,
    type ExceptionsValue,
    join,
    single,
    top,
    TOP_KEY,
    typeRef,
} from './value';


// Parse `@throws {TypeName}` / `@throws TypeName` (and `@exception`) tags on a
// function, resolving each named type to a canonical key at the function's scope.
// `declared` is true when at least one throws tag is present (opt-in checked
// exceptions); `value` is the union of the declared types.
const declaredExceptions = (
    node: FunctionLike,
    checker: ts.TypeChecker,
): { value: ExceptionsValue; declared: boolean } => {
    let value = bottom(),
        declared = false;
    for (let tag of ts.getJSDocTags(node)) {
        let name = tag.tagName.text;
        if (name !== 'throws' && name !== 'exception') continue;
        declared = true;
        let typeExpr = (tag as { typeExpression?: ts.JSDocTypeExpression })
            .typeExpression;
        if (typeExpr && typeExpr.type) {
            // `@throws {Foo}` — resolve the type node against the checker.
            let t = checker.getTypeAtLocation(typeExpr.type);
            if (t) value = join(value, refsToValue(typeRef(checker, t)));
            continue;
        }

        // `@throws Foo` — take the first identifier-ish token from the comment; we
        // have no node to resolve, so use the name as both key and display.
        let text =
            typeof tag.comment === 'string'
                ? tag.comment
                : ts.getTextOfJSDocComment(tag.comment),
            bare = (text ?? '').trim().split(/[\s,|]+/)[0];
        if (bare) value = join(value, single(bare, bare));
    }

    return { declared, value };
};


function refsToValue(
    refs: ReadonlyArray<{ key: string; display: string }>,
): ExceptionsValue {
    let v = bottom();
    for (let r of refs)
        v = join(v, r.key === TOP_KEY ? top() : single(r.key, r.display));
    return v;
}


export { declaredExceptions };
