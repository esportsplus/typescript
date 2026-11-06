import { describe, it } from 'vitest';
import { RuleTester } from 'oxlint/plugins-dev';

import path from 'path';


// The repo root, so a test filename such as `src/a.ts` resolves to this package's package.json
const ROOT = path.resolve(import.meta.dirname, '../..');


RuleTester.describe = describe;
RuleTester.it = it;


export default new RuleTester({
    cwd: ROOT,
    languageOptions: {
        parserOptions: {
            lang: 'ts'
        },
        sourceType: 'module'
    }
});
