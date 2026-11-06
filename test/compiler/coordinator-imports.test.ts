import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { ImportIntent } from '~/compiler/types';
import { isImportDeclaration, isNamedImports } from 'typescript/ast/is';
import type { Checker } from 'typescript/async';
import type { Node } from 'typescript/ast';

import { makePlugin, makeProject, named, parse, replacing, root, transform } from './coordinator-harness';
import coordinator from '~/compiler/coordinator';
import languageService from '~/compiler/language-service';
import sourcemap from '~/compiler/sourcemap';


describe('coordinator.transform imports', () => {
    afterAll(async () => {
        await languageService.dispose();
    });

    it('applies import intents', async () => {
        let intents: ImportIntent[] = [{ add: ['foo'], package: 'my-pkg' }],
            result = await transform([makePlugin(() => ({ imports: intents }))], 'let x = 1;');

        expect(result.changed).toBe(true);
        expect(result.code).toContain("import { foo } from 'my-pkg';");
    });

    it('applies replacements + imports together with AST re-parse', async () => {
        let plugin = replacing(named('OLD'), () => 'REPLACED', { imports: [{ add: ['helper'], package: 'utils' }] }),
            result = await transform([plugin], 'let OLD = 1;');

        expect(result.changed).toBe(true);
        expect(result.code).toContain('REPLACED');
        expect(result.code).toContain("import { helper } from 'utils';");
    });

    it('plugin producing replacements + prepend + imports simultaneously', async () => {
        let plugin = replacing(named('reactive'), () => 'NS.reactive', {
                imports: [{ namespace: 'NS', package: 'my-pkg', remove: ['reactive'] }],
                prepend: ['class ReactiveState {}']
            }),
            result = await transform([plugin], "import { reactive } from 'my-pkg';\nlet x = reactive(1);");

        expect(result.changed).toBe(true);
        expect(result.code).toContain('NS.reactive');
        expect(result.code).toContain('class ReactiveState {}');
        expect(result.code).toContain("import * as NS from 'my-pkg';");
        expect(result.code).not.toMatch(/import\s*\{[^}]*reactive[^}]*\}\s*from\s*'my-pkg'/);

        let nsImportIdx = result.code.indexOf("import * as NS from 'my-pkg';"),
            classIdx = result.code.indexOf('class ReactiveState {}'),
            bodyIdx = result.code.indexOf('NS.reactive');

        expect(nsImportIdx).toBeLessThan(classIdx);
        expect(classIdx).toBeLessThan(bodyIdx);
    });

    it('file with existing imports, plugin adds namespace + removes specifier', async () => {
        let plugin = makePlugin(() => ({
                imports: [{ namespace: 'NS', package: 'my-pkg', remove: ['reactive'] }]
            })),
            result = await transform([plugin], "import { other, reactive } from 'my-pkg';\nlet x = 1;");

        expect(result.changed).toBe(true);
        expect(result.code).toContain("import * as NS from 'my-pkg';");
        expect(result.code).toContain('other');
        expect(result.code).not.toMatch(/import\s*\{[^}]*reactive[^}]*\}\s*from\s*'my-pkg'/);
    });

    it('preserves a type-only import when rewriting a package\'s imports', async () => {
        let code = "import { html } from 'my-pkg';\nimport type { Renderable } from 'my-pkg';\nlet x = 1;",
            file = await parse(code),
            plugin = makePlugin(() => ({
                imports: [{ namespace: 'NS', package: 'my-pkg', remove: ['html'] }]
            })),
            result = await coordinator.transform([plugin], code, file, makeProject(file), '/root', new Map());

        expect(result.changed).toBe(true);
        expect(result.code).toContain("import * as NS from 'my-pkg';");
        // Must stay type-only: a runtime `import { Renderable }` fails when it has no runtime export
        expect(result.code).toMatch(/import\s+type\s*\{[^}]*Renderable|import\s*\{[^}]*type\s+Renderable/);
        expect(result.code).not.toMatch(/import\s*\{\s*Renderable\s*\}\s*from\s*'my-pkg'/);
    });

    it('adds specifiers to existing import', async () => {
        let plugin = makePlugin(() => ({ imports: [{ add: ['b', 'c'], package: 'pkg' }] })),
            result = await transform([plugin], "import { a } from 'pkg';\nlet x = 1;");

        expect(result.changed).toBe(true);
        expect(result.code).toContain('a');
        expect(result.code).toContain('b');
        expect(result.code).toContain('c');
        expect(result.code).toMatch(/import\s*\{[^}]*a[^}]*b[^}]*c[^}]*\}\s*from\s*'pkg'/);
    });

    it('preserves a default import when adding named imports', async () => {
        let plugin = makePlugin(() => ({ imports: [{ add: ['b'], package: 'pkg' }] })),
            result = await transform([plugin], "import React, { a } from 'pkg';\nlet x = 1;");

        expect(result.code).toContain("import React, { a, b } from 'pkg';");
    });

    it('keeps a namespace import when adding named imports', async () => {
        let plugin = makePlugin(() => ({ imports: [{ add: ['a'], package: 'pkg' }] })),
            result = await transform([plugin], "import * as ns from 'pkg';\nlet x = 1;");

        expect(result.code).toContain("import * as ns from 'pkg';");
        expect(result.code).toContain("import { a } from 'pkg';");
    });

    it('does not duplicate a requested namespace import that already exists', async () => {
        let code = "import * as ns from 'pkg';\nlet x = 1;",
            plugin = makePlugin(() => ({ imports: [{ namespace: 'ns', package: 'pkg' }] })),
            result = await transform([plugin], code);

        expect(result.changed).toBe(true);
        expect(result.code).toBe(code);
    });

    it('rewrites a side-effect-only import when adding named imports', async () => {
        let plugin = makePlugin(() => ({ imports: [{ add: ['a'], package: 'pkg' }] })),
            result = await transform([plugin], "import 'pkg';\nlet x = 1;");

        expect(result.code).toContain("import { a } from 'pkg';");
        expect(result.code).not.toContain("import 'pkg';");
    });

    it('removes specifier from import keeping others', async () => {
        let plugin = makePlugin(() => ({ imports: [{ package: 'my-pkg', remove: ['reactive'] }] })),
            result = await transform([plugin], "import { a, b, reactive } from 'my-pkg';\nlet x = 1;");

        expect(result.changed).toBe(true);
        expect(result.code).toContain('a');
        expect(result.code).toContain('b');
        expect(result.code).not.toMatch(/import\s*\{[^}]*reactive[^}]*\}\s*from\s*'my-pkg'/);
    });

    it('adds namespace import to file without package imports', async () => {
        let plugin = makePlugin(() => ({ imports: [{ namespace: 'NS', package: 'my-pkg' }] })),
            result = await transform([plugin], 'let x = 1;');

        expect(result.changed).toBe(true);
        expect(result.code).toContain("import * as NS from 'my-pkg';");
    });

    it('merges duplicate import statements', async () => {
        let plugin = makePlugin(() => ({ imports: [{ add: ['c'], package: 'pkg' }] })),
            result = await transform([plugin], "import { a } from 'pkg';\nimport { b } from 'pkg';\nlet x = 1;");

        expect(result.changed).toBe(true);
        expect(result.code.match(/import\s*\{[^}]+\}\s*from\s*'pkg'/g)).toHaveLength(1);
        expect(result.code).toContain('a');
        expect(result.code).toContain('b');
        expect(result.code).toContain('c');
    });

    it('namespace + remove specifier combined', async () => {
        let plugin = makePlugin(() => ({
                imports: [{ namespace: 'NS', package: 'my-pkg', remove: ['reactive'] }]
            })),
            result = await transform([plugin], "import { reactive } from 'my-pkg';\nlet x = 1;");

        expect(result.changed).toBe(true);
        expect(result.code).toContain("import * as NS from 'my-pkg';");
        expect(result.code).not.toMatch(/import\s*\{[^}]*reactive[^}]*\}\s*from\s*'my-pkg'/);
    });

    it('adds import to file with different package imports', async () => {
        let plugin = makePlugin(() => ({ imports: [{ add: ['y'], package: 'new-pkg' }] })),
            result = await transform([plugin], "import { x } from 'other';\nlet a = 1;");

        expect(result.changed).toBe(true);
        expect(result.code).toContain("import { x } from 'other';");
        expect(result.code).toContain("import { y } from 'new-pkg';");
    });

    it('two ImportIntents for different packages', async () => {
        let plugin = makePlugin(() => ({
                imports: [
                    { add: ['a'], package: 'pkg-1' },
                    { add: ['b'], package: 'pkg-2' }
                ]
            })),
            result = await transform([plugin], 'let x = 1;');

        expect(result.changed).toBe(true);
        expect(result.code).toBe("import { b } from 'pkg-2';\nimport { a } from 'pkg-1';\nlet x = 1;");
    });

    it('ImportIntent with only remove', async () => {
        let plugin = makePlugin(() => ({ imports: [{ package: 'pkg', remove: ['a'] }] })),
            result = await transform([plugin], "import { a, b } from 'pkg';\nlet x = 1;");

        expect(result.changed).toBe(true);
        expect(result.code).toContain('b');
        expect(result.code).not.toMatch(/import\s*\{[^}]*a[^}]*\}\s*from\s*'pkg'/);
        expect(result.code).toContain("import { b } from 'pkg';");
    });

    describe('import layout', () => {
        afterEach(async () => {
            vi.restoreAllMocks();
        });

        it('follows an import declared after other statements through the edits before it', async () => {
            let code = "import { a } from 'x';\nlet v = OLD;\nimport { b } from 'y';\nb(v, a);",
                file = await parse(code),
                reparse = vi.spyOn(languageService, 'parse'),
                plugin = replacing(named('OLD'), () => 'A_LONGER_REPLACEMENT', {
                    imports: [{ add: ['c'], package: 'y' }],
                    prepend: ['const P = 1;']
                }),
                result = await coordinator.transform([plugin], code, file, makeProject(file), root, new Map());

            expect(result.code).toBe("import { a } from 'x';\nconst P = 1;\n\nlet v = A_LONGER_REPLACEMENT;\nimport { b, c } from 'y';\nb(v, a);");
            expect(reparse).not.toHaveBeenCalled();
        });

        it('re-parses when a replacement may itself declare an import', async () => {
            let code = "import { b } from 'y';\nOLD;\nb();",
                file = await parse(code),
                reparse = vi.spyOn(languageService, 'parse'),
                plugin = replacing(named('OLD'), () => "0;\nimport { z } from 'y'", { imports: [{ add: ['c'], package: 'y' }] }),
                result = await coordinator.transform([plugin], code, file, makeProject(file), root, new Map());

            expect(result.code).toContain("import { b, c, z } from 'y';");
            expect(reparse).toHaveBeenCalledTimes(1);
        });

        it('re-parses when a replacement starts the first statement after the imports', async () => {
            let code = "import { b } from 'y';\nOLD();",
                file = await parse(code),
                reparse = vi.spyOn(languageService, 'parse'),
                plugin = replacing(named('OLD'), () => 'NEW', { imports: [{ add: ['c'], package: 'y' }] }),
                result = await coordinator.transform([plugin], code, file, makeProject(file), root, new Map());

            expect(result.code).toBe("import { b, c } from 'y';\nNEW();");
            expect(reparse).toHaveBeenCalledTimes(1);
        });
    });

    describe('applyImports batching', () => {
        it('resolves barrel removals before reparsing and preserves unrelated bindings and source positions', async () => {
            let code = [
                    "import fallback, { html, reactive, other, type Value } from './app';",
                    "import * as app from './app';",
                    "import { reactive as untouched } from './other';",
                    'export const value = 1;'
                ].join('\n'),
                file = await parse(code),
                origins = new Map<Node, string>(),
                project = makeProject(file);

            for (let statement of file.statements) {
                let bindings = isImportDeclaration(statement) ? statement.importClause?.namedBindings : undefined;

                if (!bindings || !isNamedImports(bindings)) {
                    continue;
                }

                for (let { name } of bindings.elements) {
                    if (name.text === 'html' || name.text === 'reactive') {
                        origins.set(name, name.text === 'html' ? 'template-pkg' : 'reactivity-pkg');
                    }
                }
            }

            project.checker = {
                getSymbolAtLocation: (node: Node) => ({
                    declarations: [{ path: `${root}/node_modules/${origins.get(node) ?? 'other-pkg'}/index.d.ts` }]
                })
            } as unknown as Checker;

            let plugin = makePlugin(() => ({
                    imports: [
                        { namespace: 'template', package: 'template-pkg', remove: ['html'] },
                        { namespace: 'reactivity', package: 'reactivity-pkg', remove: ['reactive'] }
                    ],
                    prepend: ['const generated = true;']
                })),
                result = await coordinator.transform([plugin], code, file, project, root, new Map());

            expect(result.code).toContain("import fallback, { other, type Value } from './app';");
            expect(result.code).toContain("import * as app from './app';");
            expect(result.code).toContain("import { reactive as untouched } from './other';");
            expect(result.code).toContain("import * as template from 'template-pkg';");
            expect(result.code).toContain("import * as reactivity from 'reactivity-pkg';");
            expect(result.code).not.toContain('{ html');
            expect(sourcemap.resolveOffset(result.map, result.code.indexOf('export const value'))).toBe(code.indexOf('export const value'));
        });

        it('batches multiple intents for the same package into one modify call', async () => {
            let plugin = makePlugin(() => ({
                    imports: [
                        { add: ['foo'], package: '@pkg/a' },
                        { add: ['bar'], package: '@pkg/a' },
                        { add: ['baz'], package: '@pkg/a' }
                    ]
                })),
                result = await transform([plugin], 'let x = 1;');

            expect(result.changed).toBe(true);
            expect(result.code).toContain("import { bar, baz, foo } from '@pkg/a';");
            expect(result.code.match(/import\s*\{[^}]+\}\s*from\s*'@pkg\/a'/g)).toHaveLength(1);
        });

        it('re-parses only between distinct packages', async () => {
            let plugin = makePlugin(() => ({
                    imports: [
                        { add: ['foo'], package: '@pkg/a' },
                        { add: ['bar'], package: '@pkg/a' },
                        { add: ['qux'], package: '@pkg/b' }
                    ]
                })),
                result = await transform([plugin], 'let x = 1;');

            expect(result.changed).toBe(true);
            expect(result.code).toContain("import { bar, foo } from '@pkg/a';");
            expect(result.code).toContain("import { qux } from '@pkg/b';");
        });

        it('merges add and remove for same package', async () => {
            let plugin = makePlugin(() => ({
                    imports: [
                        { add: ['baz'], package: '@pkg/a' },
                        { package: '@pkg/a', remove: ['bar'] }
                    ]
                })),
                result = await transform([plugin], "import { bar, foo } from '@pkg/a';\nlet x = 1;");

            expect(result.changed).toBe(true);
            expect(result.code).toContain("import { baz, foo } from '@pkg/a';");
            expect(result.code).not.toMatch(/import\s*\{[^}]*bar[^}]*\}\s*from\s*'@pkg\/a'/);
        });

        it('preserves namespace across merged intents', async () => {
            let plugin = makePlugin(() => ({
                    imports: [
                        { namespace: 'utils', package: '@pkg/a' },
                        { add: ['foo'], package: '@pkg/a' }
                    ]
                })),
                result = await transform([plugin], 'let x = 1;');

            expect(result.changed).toBe(true);
            expect(result.code).toContain("import * as utils from '@pkg/a';");
            expect(result.code).toContain("import { foo } from '@pkg/a';");
        });
    });
});
