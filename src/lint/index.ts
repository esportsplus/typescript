import { noChainedTypeAssertionsRule } from './anti-slop/rules/no-chained-type-assertions';
import { noConditionalEmptyObjectSpreadRule } from './anti-slop/rules/no-conditional-empty-object-spread';
import { noForbiddenTermInSymbolNamesRule } from './anti-slop/rules/no-shape-in-symbol-names';
import { noKnownValueWideningRule } from './anti-slop/rules/no-known-value-widening';
import { noModuleMockingRule } from './anti-slop/rules/no-module-mocking';
import { noObjectParametersRule } from './anti-slop/rules/no-object-parameters';
import { noReflectApplyRule } from './anti-slop/rules/no-reflect-apply';
import { noReflectGetRule } from './anti-slop/rules/no-reflect-get';
import { noRuntimeTypeofRule } from './anti-slop/rules/no-runtime-typeof';
import { noUnknownTypeAliasesRule } from './anti-slop/rules/no-unknown-type-aliases';
import { noUnsafeDictionaryTypeRule } from './anti-slop/rules/no-unsafe-dictionary-type';
import { noWidenThenAssertRule } from './anti-slop/rules/no-widen-then-assert';
import type { Plugin } from '@oxlint/plugins';

import cachedLength from './rules/cached-length';
import errorPrefix from './rules/error-prefix';
import fileOrder from './rules/file-order';
import functionStyle from './rules/function-style';
import letStyle from './rules/let-style';
import namedBarrels from './rules/named-barrels';
import noExistenceOnlyAssertion from './rules/no-existence-only-assertion';
import noFixedSleep from './rules/no-fixed-sleep';
import noNestedFunctions from './rules/no-nested-functions';
import noParamDestructuring from './rules/no-param-destructuring';
import noUnusedExpressions from './rules/no-unused-expressions';
import regexAtModuleLevel from './rules/regex-at-module-level';


// The coding-standards oxlint plugin; `oxlintrc.json` loads the compiled `build/lint/index.js`. The
// anti-slop rules are vendored from dmmulroy/anti-slop (MIT), see `anti-slop/UPSTREAM.md`
export default {
    meta: {
        name: 'standards'
    },
    rules: {
        'cached-length': cachedLength,
        'error-prefix': errorPrefix,
        'file-order': fileOrder,
        'function-style': functionStyle,
        'let-style': letStyle,
        'named-barrels': namedBarrels,
        'no-chained-type-assertions': noChainedTypeAssertionsRule,
        'no-conditional-empty-object-spread': noConditionalEmptyObjectSpreadRule,
        'no-existence-only-assertion': noExistenceOnlyAssertion,
        'no-fixed-sleep': noFixedSleep,
        'no-known-value-widening': noKnownValueWideningRule,
        'no-module-mocking': noModuleMockingRule,
        'no-nested-functions': noNestedFunctions,
        'no-object-parameters': noObjectParametersRule,
        'no-param-destructuring': noParamDestructuring,
        'no-reflect-apply': noReflectApplyRule,
        'no-reflect-get': noReflectGetRule,
        'no-runtime-typeof': noRuntimeTypeofRule,
        'no-shape-in-symbol-names': noForbiddenTermInSymbolNamesRule,
        'no-unknown-type-aliases': noUnknownTypeAliasesRule,
        'no-unsafe-dictionary-type': noUnsafeDictionaryTypeRule,
        'no-unused-expressions': noUnusedExpressions,
        'no-widen-then-assert': noWidenThenAssertRule,
        'regex-at-module-level': regexAtModuleLevel
    }
} satisfies Plugin;
