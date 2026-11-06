import "../../tester";
import { RuleTester } from "oxlint/plugins-dev";

import { noModuleMockingRule } from "../../../../src/lint/anti-slop/rules/no-module-mocking";


const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

const error = { messageId: "moduleMock" };

tester.run("anti-slop/no-module-mocking", noModuleMockingRule, {
  invalid: [
    { code: "vi.mock('./user-store');", errors: [error] },
    { code: "jest.mock('./user-store');", errors: [error] },
    { code: "vi['doMock']('./user-store');", errors: [error] },
    { code: "jest.unstable_mockModule('./user-store');", errors: [error] },
    { code: "import { vi } from 'vitest'; vi.mock('./user-store');", errors: [error] },
    { code: "import { vi as testApi } from 'vitest'; testApi.mock('./user-store');", errors: [error] },
    {
      code: "import { jest } from '@jest/globals'; jest.mock('./user-store');",
      errors: [error],
    },
  ],
  valid: [
    "const store = new InMemoryUserStore();",
    "vi.spyOn(store, 'save');",
    "const vi = { mock() {} }; vi.mock();",
    "function test(jest: { mock(): void }) { jest.mock(); }",
    "import { vi as localVi } from './helpers'; localVi.mock('./module');",
  ],
});

tester.run("anti-slop/no-module-mocking (branches)", noModuleMockingRule, {
  invalid: [
    { code: "vi.mock('./module');", errors: [error], languageOptions: { globals: { vi: "readonly" } }, name: "configured global" },
    { code: "vi['doMock']('./module');", errors: [error], name: "computed doMock" },
    { code: "jest['mock']('./module');", errors: [error], name: "computed mock" },
    { code: "vi['unstable_mockModule']('./module');", errors: [error], name: "computed unstable_mockModule" },
    { code: "import { 'vi' as v } from 'vitest'; v.mock('./module');", errors: [error], name: "string-named import" },
  ],
  valid: [
    "class A extends B { constructor() { super(); } }",
    "mock('./module');",
    "this.vi.mock('./module');",
    "import vi from 'vitest'; vi.mock('./module');",
    "import { other as vi } from 'vitest'; vi.mock('./module');",
    "vi[method]('./module');",
    "vi['spyOn']('./module');",
    "vi.spyOn(owner, 'method');",
    "import { vi } from 'vitest'; class A { #mock() {} m() { vi.#mock(); } }",
  ],
});
