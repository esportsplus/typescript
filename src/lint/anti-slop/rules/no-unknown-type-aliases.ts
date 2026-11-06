import { defineRule } from "@oxlint/plugins";

import type { ESTree } from "@oxlint/plugins";

import {
	createTypeAliasEnvironment,
	resolvedTypeMatches,
	type TypeAliasEnvironment,
} from "../shared/type-alias-resolution";


/** Ban named aliases that merely conceal TypeScript's unknown top type. */
export const noUnknownTypeAliasesRule = defineRule({
	createOnce(context) {
		let environment: TypeAliasEnvironment | null = null,
      resolvesToUnknown = (type: ESTree.TSType): boolean =>
    			environment !== null &&
    			resolvedTypeMatches(type, environment, (resolved, matches) => {
    				if (resolved.type === "TSUnknownKeyword") return true;
    				return resolved.type === "TSUnionType" && resolved.types.some(matches);
    			});

		return {
			Program(node) {
				environment = createTypeAliasEnvironment(
					node,
					context.sourceCode.visitorKeys,
				);
			},
			TSTypeAliasDeclaration(node) {
				if (!resolvesToUnknown(node.typeAnnotation)) return;
				context.report({
					data: { alias: node.id.name },
					messageId: "unknownAlias",
					node: node.id,
				});
			},
		};
	},
	meta: {
		docs: {
			description:
				"Disallow type aliases whose resolved type is unknown; unknown must remain visible at an allowed boundary.",
		},
		messages: {
			unknownAlias:
				"Type alias `{{alias}}` hides `unknown`. Keep `unknown` explicit at the parsing boundary or on an allowed `cause` field; otherwise use the parsed owner type.",
		},
		type: "problem",
	},
});
