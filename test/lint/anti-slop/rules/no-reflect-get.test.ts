import "../../tester";
import { RuleTester } from "oxlint/plugins-dev";

import { noReflectGetRule } from "../../../../src/lint/anti-slop/rules/no-reflect-get";


const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

const error = { messageId: "reflectGet" };

tester.run("anti-slop/no-reflect-get", noReflectGetRule, {
  invalid: [
    { code: "const value = Reflect.get(owner, key);", errors: [error], name: "static access" },
    { code: "const value = Reflect['get'](owner, key);", errors: [error], name: "computed access" },
  ],
  valid: [
    "const value = owner.property;",
    "const value = owner[key];",
    "Reflect.set(owner, key, value);",
    "const Reflect = { get() { return 1; } }; Reflect.get();",
    "function read(Reflect: { get(): number }) { return Reflect.get(); }",
  ],
});

tester.run("anti-slop/no-reflect-get (branches)", noReflectGetRule, {
  invalid: [
    {
      code: "const value = Reflect.get(owner, key);",
      errors: [error],
      languageOptions: { globals: { Reflect: "readonly" } },
      name: "configured global",
    },
  ],
  valid: [
    "class A extends B { constructor() { super(); } }",
    "get(owner, key);",
    "const value = Reflect.other(owner, key);",
    "const value = Reflect[method](owner, key);",
    "const value = Reflect['other'](owner, key);",
    "const value = this.Reflect.get(owner, key);",
  ],
});
