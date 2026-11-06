import type { ESTree, Scope, SourceCode, Variable } from "@oxlint/plugins";


/** Resolve an identifier to its binding by walking lexical scopes upward. */
export const resolveVariable = (
	sourceCode: SourceCode,
	identifier: ESTree.IdentifierReference,
): Variable | null => {
	let scope: Scope | null = sourceCode.getScope(identifier);
	while (scope !== null) {
		let variable = scope.set.get(identifier.name);
		if (variable !== undefined) return variable;
		scope = scope.upper;
	}

	return null;
};
