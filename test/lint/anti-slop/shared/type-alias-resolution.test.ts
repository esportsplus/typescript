import { expect, it } from "vitest";
import { RuleTester } from "oxlint/plugins-dev";

import { createTypeAliasEnvironment } from "../../../../src/lint/anti-slop/shared/type-alias-resolution";
import "../../tester";

import type { Context, ESTree } from "@oxlint/plugins";


let calls: unknown[] = [];

const rule = {
  create: (context: Context) => ({
    Program(node: ESTree.Program) {
      calls.push(createTypeAliasEnvironment(node, context.sourceCode.visitorKeys));
      calls.push(createTypeAliasEnvironment(node, context.sourceCode.visitorKeys));
    },
  }),
};

new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } }).run("type-alias-resolution cache", rule, {
  invalid: [],
  valid: ["type A = string;"],
});

it("reuses one environment per program", () => {
  expect(calls).toHaveLength(2);
  expect(calls[1]).toBe(calls[0]);
});
