import "../../tester";
import { RuleTester } from "oxlint/plugins-dev";

import { noConditionalEmptyObjectSpreadRule } from "../../../../src/lint/anti-slop/rules/no-conditional-empty-object-spread";


const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

const error = { messageId: "avoid" };

if (noConditionalEmptyObjectSpreadRule.meta?.fixable !== undefined) {
  throw new Error("@esportsplus/typescript: The rule must not offer an unsafe semantics-changing fix.");
}

tester.run(
  "anti-slop/no-conditional-empty-object-spread",
  noConditionalEmptyObjectSpreadRule,
  {
    valid: [
      "const result = { value };",
      "const result = { ...values };",
      "const result = condition ? { value } : {};",
    ],
    invalid: [
      {
        code: "const result = { ...(value !== undefined ? { value } : {}) };",
        errors: [error],
      },
      {
        code: "const result = { ...(condition ? {} : { value }) };",
        errors: [error],
      },
    ],
  },
);

tester.run("anti-slop/no-conditional-empty-object-spread (branches)", noConditionalEmptyObjectSpreadRule, {
  valid: ["const list = [...(enabled ? values : {})];", "call(...(enabled ? values : {}));"],
  invalid: [],
});
