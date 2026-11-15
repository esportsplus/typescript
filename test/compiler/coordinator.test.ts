import { afterAll, describe, expect, it } from 'vitest';
import type { Checker, Program } from 'typescript/async';
import type { Plugin } from '~/compiler/types';
import { isCallExpression, isIdentifier } from 'typescript/ast/is';
import type { Node, SourceFile } from 'typescript/ast';

import { fileName, find, makePlugin, makeProject, named, parse, replacing, root, transform } from './coordinator-harness';
import coordinator from '~/compiler/coordinator';
import languageService from '~/compiler/language-service';
import sourcemap from '~/compiler/sourcemap';


describe('coordinator.transform', () => {
    afterAll(async () => {
        await languageService.dispose();
    });

    it('returns unchanged when no plugins', async () => {
        let code = 'let x = 1;',
            result = await transform([], code);

        expect(result.changed).toBe(false);
        expect(result.code).toBe(code);
    });

    it('hands every plugin one memoized checker per program', async () => {
        let code = 'let x = 1;',
            file = await parse(code),
            calls = 0,
            project = {
                checker: { getTypeAtLocation: () => ++calls } as unknown as Checker,
                program: { getSourceFile: () => file } as unknown as Program
            },
            seen: Checker[] = [],
            plugin: Plugin = {
                transform: async (ctx) => {
                    seen.push(ctx.checker);
                    await ctx.checker.getTypeAtLocation(file);

                    return {};
                }
            };

        await coordinator.transform([plugin, plugin], code, file, project, root, new Map());

        expect(seen).toHaveLength(2);
        expect(seen[0]).toBe(seen[1]);
        expect(seen[0]).not.toBe(project.checker);
        expect(calls).toBe(1);
    });

    it('applies replacement intents', async () => {
        let result = await transform([replacing(named('OLD'), () => 'NEW')], 'let x = OLD;');

        expect(result.changed).toBe(true);
        expect(result.code).toContain('NEW');
        expect(result.code).not.toContain('OLD');
    });

    it('applies prepend after imports', async () => {
        let plugin = makePlugin(() => ({ prepend: ['const GENERATED = true;'] })),
            result = await transform([plugin], "import { a } from 'pkg';\nlet x = 1;");

        expect(result.changed).toBe(true);
        expect(result.code).toContain('const GENERATED = true;');

        let importIdx = result.code.indexOf("import { a } from 'pkg';"),
            generatedIdx = result.code.indexOf('const GENERATED = true;'),
            letIdx = result.code.indexOf('let x = 1;');

        expect(importIdx).toBeLessThan(generatedIdx);
        expect(generatedIdx).toBeLessThan(letIdx);
    });

    it('skips plugin when patterns do not match', async () => {
        let plugin: Plugin = {
                patterns: ['MAGIC_TOKEN'],
                transform: async () => ({ prepend: ['SHOULD_NOT_APPEAR'] })
            },
            result = await transform([plugin], 'let x = 1;');

        expect(result.changed).toBe(false);
        expect(result.code).not.toContain('SHOULD_NOT_APPEAR');
    });

    it('runs plugin when patterns match', async () => {
        let plugin: Plugin = {
                patterns: ['MAGIC_TOKEN'],
                transform: async () => ({ prepend: ['const FOUND = true;'] })
            },
            result = await transform([plugin], 'let MAGIC_TOKEN = 1;');

        expect(result.changed).toBe(true);
        expect(result.code).toContain('const FOUND = true;');
    });

    it('re-parses AST between replacements and prepend', async () => {
        let plugin = replacing(named('OLD'), () => 'REPLACED_LONGER_NAME', { prepend: ['const PREPENDED = true;'] }),
            result = await transform([plugin], "import { a } from 'pkg';\nlet OLD = 1;\nlet y = 2;");

        expect(result.changed).toBe(true);
        expect(result.code).toContain('REPLACED_LONGER_NAME');
        expect(result.code).toContain('const PREPENDED = true;');

        let importEnd = result.code.indexOf("';") + 2,
            prependIdx = result.code.indexOf('const PREPENDED = true;');

        expect(prependIdx).toBeGreaterThan(importEnd);
    });

    it('chains multiple plugins', async () => {
        let plugin1 = makePlugin(() => ({ prepend: ['const A = 1;'] })),
            plugin2 = makePlugin(() => ({ prepend: ['const B = 2;'] })),
            result = await transform([plugin1, plugin2], 'let x = 1;');

        expect(result.changed).toBe(true);
        expect(result.code).toContain('const A = 1;');
        expect(result.code).toContain('const B = 2;');
    });

    it('shares context between plugins', async () => {
        let plugin1 = makePlugin((ctx) => {
                ctx.shared.set('key', 'value');
                return { prepend: ['const A = 1;'] };
            }),
            plugin2 = makePlugin((ctx) => {
                let val = ctx.shared.get('key');

                return { prepend: [`const B = '${String(val)}';`] };
            }),
            result = await transform([plugin1, plugin2], 'let x = 1;');

        expect(result.changed).toBe(true);
        expect(result.code).toContain("const B = 'value';");
    });

    it('plugin with generate() closures capturing scope variables', async () => {
        let plugin = makePlugin((ctx) => {
                let node = find(ctx.sourceFile, named('myVar')).at(-1);

                if (!node || !isIdentifier(node)) {
                    return {};
                }

                let varname = node.text;

                return { replacements: [{ generate: () => `NS.write(${varname}, ${varname}.value)`, node }] };
            }),
            result = await transform([plugin], 'let myVar = 1;');

        expect(result.changed).toBe(true);
        expect(result.code).toContain('NS.write(myVar, myVar.value)');
    });

    it('multiple non-overlapping replacements', async () => {
        let plugin = makePlugin((ctx) => ({
                replacements: find(ctx.sourceFile, n => isIdentifier(n) && (n.text === 'OLD1' || n.text === 'OLD2')).map(node => ({
                    generate: () => node.getText(ctx.sourceFile) === 'OLD1' ? 'NEW1' : 'NEW2',
                    node
                }))
            })),
            result = await transform([plugin], 'let OLD1 = 1; let OLD2 = 2;');

        expect(result.changed).toBe(true);
        expect(result.code).toContain('NEW1');
        expect(result.code).toContain('NEW2');
        expect(result.code).not.toContain('OLD1');
        expect(result.code).not.toContain('OLD2');
    });

    it('replacement with empty string deletes a node', async () => {
        let result = await transform([replacing(named('DELETEME'), () => '')], 'let DELETEME = 1;');

        expect(result.changed).toBe(true);
        expect(result.code).not.toContain('DELETEME');
    });

    it('replacement at file start', async () => {
        let result = await transform([replacing(named('FIRST_TOKEN'), () => 'REPLACED_FIRST')], 'FIRST_TOKEN;');

        expect(result.changed).toBe(true);
        expect(result.code).toContain('REPLACED_FIRST');
        expect(result.code.indexOf('REPLACED_FIRST')).toBe(0);
    });

    it('every plugin receives the original code and source file', async () => {
        let code = 'let OLD = 1;',
            file = await parse(code),
            seen: [string, SourceFile][] = [],
            plugin2 = makePlugin((ctx) => {
                seen.push([ctx.code, ctx.sourceFile]);

                return {};
            }),
            result = await coordinator.transform(
                [replacing(named('OLD'), () => 'TRANSFORMED'), plugin2],
                code,
                file,
                makeProject(file),
                root,
                new Map()
            );

        expect(result.code).toBe('let TRANSFORMED = 1;');
        expect(seen).toEqual([[code, file]]);
    });

    it('three plugins — first skipped, second and third run', async () => {
        let plugin1: Plugin = {
                patterns: ['MISSING'],
                transform: async () => ({ prepend: ['const SHOULD_NOT_APPEAR = true;'] })
            },
            plugin2 = makePlugin(() => ({ prepend: ['const A = 1;'] })),
            plugin3 = makePlugin(() => ({ prepend: ['const B = 2;'] })),
            result = await transform([plugin1, plugin2, plugin3], 'let x = 1;');

        expect(result.changed).toBe(true);
        expect(result.code).not.toContain('SHOULD_NOT_APPEAR');
        expect(result.code).toContain('const A = 1;');
        expect(result.code).toContain('const B = 2;');
    });

    it('generate() receives correct sourceFile after prior replacement', async () => {
        let plugin = replacing(named('TARGET'), (sf) => `REPLACED_IN_${sf.fileName}`),
            result = await transform([plugin], "let TARGET = 'hello';");

        expect(result.changed).toBe(true);
        expect(result.code).toContain(`REPLACED_IN_${fileName}`);
    });

    it('pattern in string literal still matches', async () => {
        let plugin: Plugin = {
                patterns: ['reactive('],
                transform: async () => ({ prepend: ['const MATCHED = true;'] })
            },
            result = await transform([plugin], 'let x = "reactive(";');

        expect(result.changed).toBe(true);
        expect(result.code).toContain('const MATCHED = true;');
    });

    it('multiple patterns, only one matches', async () => {
        let plugin: Plugin = {
                patterns: ['MISSING', 'PRESENT'],
                transform: async () => ({ prepend: ['const FOUND = true;'] })
            },
            result = await transform([plugin], 'let PRESENT = 1;');

        expect(result.changed).toBe(true);
        expect(result.code).toContain('const FOUND = true;');
    });

    it('no patterns property — plugin always runs', async () => {
        let result = await transform([makePlugin(() => ({ prepend: ['const ALWAYS = true;'] }))], 'let x = 1;');

        expect(result.changed).toBe(true);
        expect(result.code).toContain('const ALWAYS = true;');
    });

    it('no imports — prepend goes to start', async () => {
        let result = await transform([makePlugin(() => ({ prepend: ['const A = 1;'] }))], 'let x = 1;');

        expect(result.changed).toBe(true);
        expect(result.code.indexOf('const A = 1;')).toBeLessThan(result.code.indexOf('let x = 1;'));
    });

    it('keeps a shebang, head comments and directives ahead of prepends and imports', async () => {
        let plugin = makePlugin(() => ({ imports: [{ add: ['foo'], package: 'pkg' }], prepend: ['const A = 1;'] })),
            result = await transform([plugin], "#!/usr/bin/env node\n// license\n\n'use client';\n'use strict';\nlet x = 1;");

        expect(result.code.startsWith("#!/usr/bin/env node\n// license\n\n'use client';\n'use strict';\n")).toBe(true);
        expect(result.code).toContain("import { foo } from 'pkg';");
        expect(result.code.indexOf('const A = 1;')).toBeLessThan(result.code.indexOf('let x = 1;'));
    });

    it('multiple prepend strings appear in order', async () => {
        let result = await transform([makePlugin(() => ({ prepend: ['const A = 1;', 'const B = 2;'] }))], 'let x = 1;');

        expect(result.changed).toBe(true);
        expect(result.code).toContain('const A = 1;');
        expect(result.code).toContain('const B = 2;');
        expect(result.code.indexOf('const A = 1;')).toBeLessThan(result.code.indexOf('const B = 2;'));
    });

    it('propagates plugin.transform() exception', async () => {
        let plugin = makePlugin(() => { throw new Error('@esportsplus/typescript: plugin crashed'); });

        await expect(transform([plugin], 'let x = 1;')).rejects.toThrow('plugin crashed');
    });

    it('every plugin analyses the project program, which stays in place', async () => {
        let code = 'let x = 1;',
            file = await parse(code),
            project = makeProject(file),
            seen: Program[] = [],
            plugin1 = makePlugin((ctx) => {
                seen.push(ctx.program);

                return { prepend: ['const A = 1;'] };
            }),
            plugin2 = makePlugin((ctx) => {
                seen.push(ctx.program);

                return {};
            });

        await coordinator.transform([plugin1, plugin2], code, file, project, root, new Map());

        expect(seen).toEqual([project.program, project.program]);
    });

    describe('replacement composition', () => {
        function wrapping(predicate: (node: Node) => boolean, wrap: (inner: string) => string): Plugin {
            return makePlugin(ctx => ({
                replacements: find(ctx.sourceFile, predicate).map(node => ({
                    generate: (_sf: SourceFile, text: (node: Node) => string) => wrap(text(node)),
                    node
                }))
            }));
        }

        it("nests one plugin's intents, the outer generating from the inner's output", async () => {
            let result = await transform([wrapping(isCallExpression, inner => `[${inner}]`)], 'let v = f(g(1));');

            expect(result.code).toBe('let v = [f([g(1)])];');
        });

        it('nests replacements across plugins both ways', async () => {
            let code = 'let v = f(a);',
                outerFirst = wrapping(isCallExpression, inner => `outer(${inner})`),
                innerSecond = wrapping(named('a'), inner => `${inner}.value`);

            expect((await transform([outerFirst, innerSecond], code)).code).toBe('let v = outer(f(a.value));');
            expect((await transform([innerSecond, outerFirst], code)).code).toBe('let v = outer(f(a.value));');
        });

        it('treats a later plugin as the outer of two equal ranges', async () => {
            let result = await transform(
                [wrapping(named('a'), inner => `first(${inner})`), wrapping(named('a'), inner => `second(${inner})`)],
                'let v = a;'
            );

            expect(result.code).toBe('let v = second(first(a));');
        });

        it('applies the replacements inside any node text() is asked for', async () => {
            let code = 'let a = 1;\nlet b = x;',
                file = await parse(code),
                [x] = find(file, named('x')),
                [literal] = find(file, n => n.getText(file) === '1'),
                source = file.statements[0],
                copy = makePlugin(() => ({
                    replacements: [
                        { generate: () => 'one', node: literal },
                        { generate: (_sf: SourceFile, text: (node: Node) => string) => JSON.stringify(text(source)), node: x }
                    ]
                })),
                result = await coordinator.transform([copy], code, file, makeProject(file), root, new Map());

            expect(result.code).toBe('let a = one;\nlet b = "let a = one;";');
        });

        it('evaluates function prepends after composition, with text()', async () => {
            let code = 'let v = a;',
                file = await parse(code),
                [statement] = file.statements,
                recorded: string[] = [],
                reads = wrapping(named('a'), inner => `${inner}.value`),
                hoisting = makePlugin(() => ({
                    prepend: [
                        'const plain = 1;',
                        (text) => `const hoisted = ${JSON.stringify(text(statement))}; // ${recorded.join(',')}`
                    ],
                    replacements: find(file, named('v')).map(node => ({
                        generate: () => {
                            recorded.push('generated');

                            return 'w';
                        },
                        node
                    }))
                })),
                result = await coordinator.transform([hoisting, reads], code, file, makeProject(file), root, new Map());

            expect(result.code).toBe('const plain = 1;\nconst hoisted = "let w = a.value;"; // generated\nlet w = a.value;');
        });

        it('fails naming both plugins when two replacements overlap without nesting', async () => {
            let span = (start: number, end: number) => ({ end, getStart: () => start, parent: undefined }) as unknown as Node,
                first: Plugin = { name: 'first-plugin', transform: async () => ({ replacements: [{ generate: () => 'A', node: span(4, 9) }] }) },
                second: Plugin = { transform: async () => ({ replacements: [{ generate: () => 'B', node: span(6, 13) }] }) };

            await expect(transform([first, second], 'let value = 1;')).rejects
                .toThrow(/first-plugin \(4-9\) and plugin #2 \(6-13\).*overlap/);
        });
    });

    describe('surfaced mapping', () => {
        it('surfaces an identity mapping when no plugins run', async () => {
            let code = 'let x = 1;\nlet y = 2;',
                result = await transform([], code);

            expect(result.map.generations).toEqual([]);
            expect(sourcemap.originalPositionFor(result.map, result.code, code, 1, 4)).toEqual({ column: 4, line: 1 });
        });

        it('prepend-only: shifts post-injection lines back to their real source lines', async () => {
            let code = 'let a = 1;\nlet b = 2;',
                result = await transform([makePlugin(() => ({ prepend: ['const INJECTED = 0;'] }))], code);

            expect(result.changed).toBe(true);
            expect(sourcemap.originalPositionFor(result.map, result.code, code, 1, 4)).toEqual({ column: 4, line: 0 });
            expect(sourcemap.originalPositionFor(result.map, result.code, code, 2, 4)).toEqual({ column: 4, line: 1 });
        });

        it('import-injection: the untouched body maps back past the injected import', async () => {
            let code = 'let x = 1;',
                result = await transform([makePlugin(() => ({ imports: [{ add: ['foo'], package: 'my-pkg' }] }))], code);

            expect(result.changed).toBe(true);
            expect(result.code).toContain("import { foo } from 'my-pkg';");
            expect(sourcemap.originalPositionFor(result.map, result.code, code, 1, 4)).toEqual({ column: 4, line: 0 });
        });

        it('replacement with line growth: text after the grown span maps to the real line', async () => {
            let code = 'let x = OLD;',
                result = await transform([replacing(named('OLD'), () => 'NEW\nEXTRA')], code);

            expect(result.changed).toBe(true);
            expect(result.code).toBe('let x = NEW\nEXTRA;');
            expect(sourcemap.originalPositionFor(result.map, result.code, code, 0, 0)).toEqual({ column: 0, line: 0 });
            expect(sourcemap.originalPositionFor(result.map, result.code, code, 1, 5)).toEqual({ column: 11, line: 0 });
        });

        it('replacement with line shrink: a multi-line node collapses and later text keeps its real line', async () => {
            let code = 'let x = foo(\n    1\n);',
                result = await transform([replacing(isCallExpression, () => 'BAR')], code);

            expect(result.changed).toBe(true);
            expect(result.code).toBe('let x = BAR;');
            expect(sourcemap.originalPositionFor(result.map, result.code, code, 0, 11)).toEqual({ column: 1, line: 2 });
        });

        it('multi-plugin chaining: two prepend generations compose into one mapping', async () => {
            let code = 'let a = 1;\nlet b = 2;',
                plugin1 = makePlugin(() => ({ prepend: ['const P1 = 1;'] })),
                plugin2 = makePlugin(() => ({ prepend: ['const P2 = 2;'] })),
                result = await transform([plugin1, plugin2], code);

            expect(result.changed).toBe(true);
            expect(result.map.generations.length).toBe(2);
            expect(sourcemap.originalPositionFor(result.map, result.code, code, 2, 4)).toEqual({ column: 4, line: 0 });
            expect(sourcemap.originalPositionFor(result.map, result.code, code, 3, 4)).toEqual({ column: 4, line: 1 });
        });
    });
});

describe('coordinator.accepts', () => {
    let plugins: Plugin[] = [{ patterns: ['reactive('], transform: async () => ({}) }, { patterns: ['html`'], transform: async () => ({}) }];

    it('is false when no plugin pattern occurs in the code', async () => {
        expect(coordinator.accepts(plugins, 'let x = 1;')).toBe(false);
    });

    it('is true when any plugin pattern occurs in the code', async () => {
        expect(coordinator.accepts(plugins, 'let x = html`<b></b>`;')).toBe(true);
    });

    it('is true for a plugin without patterns, which runs on every file', async () => {
        expect(coordinator.accepts([{ transform: async () => ({}) }], 'let x = 1;')).toBe(true);
    });

    it('is false with no plugins', async () => {
        expect(coordinator.accepts([], 'let x = 1;')).toBe(false);
    });
});
