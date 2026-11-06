import type { ESTree } from "@oxlint/plugins";

import { lexicalTypeParameterNames } from "./lexical-type-parameters";


type VisitorKeys = Readonly<Record<string, readonly string[]>>;
type TypeScope = ESTree.Node;

type TypeBinding = {
	readonly alias: ESTree.TSTypeAliasDeclaration | null;
	readonly name: string;
	readonly scope: TypeScope;
};

type Substitution = {
	readonly substitutions: Substitutions;
	readonly type: ESTree.TSType;
};

type Substitutions = ReadonlyMap<string, Substitution>;

export type TypeAliasEnvironment = {
	readonly aliases: readonly ESTree.TSTypeAliasDeclaration[];
	readonly bindingsByName: ReadonlyMap<string, readonly TypeBinding[]>;
	readonly visitorKeys: VisitorKeys;
};

export type ResolvedTypeMatcher = (
	type: ESTree.TSType,
	matches: (child: ESTree.TSType) => boolean,
) => boolean;


const environmentsByProgram = new WeakMap<ESTree.Program, TypeAliasEnvironment>();


function isNode(value: unknown): value is ESTree.Node {
	return (
		typeof value === "object" &&
		value !== null &&
		"type" in value &&
		typeof value.type === "string"
	);
}

// The nearest block-like ancestor, or the Program the walk ends at
function enclosingTypeScope(node: ESTree.Node): TypeScope {
	let current: ESTree.Node = node;
	while (current.parent !== null) {
		current = current.parent;
		if (
			current.type === "BlockStatement" ||
			current.type === "TSModuleBlock" ||
			current.type === "StaticBlock" ||
			current.type === "SwitchStatement"
		) {
			return current;
		}
	}

	return current;
}

function declaredTypeBinding(node: ESTree.Node): {
	readonly alias: ESTree.TSTypeAliasDeclaration | null;
	readonly name: string;
} | null {
	if (node.type === "TSTypeAliasDeclaration") {
		return { alias: node, name: node.id.name };
	}

	if (
		node.type === "TSInterfaceDeclaration" ||
		node.type === "TSEnumDeclaration" ||
		node.type === "ClassDeclaration" ||
		node.type === "ClassExpression"
	) {
		return node.id === null ? null : { alias: null, name: node.id.name };
	}

	if (
		node.type === "ImportSpecifier" ||
		node.type === "ImportDefaultSpecifier" ||
		node.type === "ImportNamespaceSpecifier"
	) {
		return { alias: null, name: node.local.name };
	}

	return null;
}

function collectTypeBindings(
	node: ESTree.Node,
	visitorKeys: VisitorKeys,
	bindingsByName: Map<string, TypeBinding[]>,
	aliases: ESTree.TSTypeAliasDeclaration[],
): void {
	let declared = declaredTypeBinding(node);
	if (declared !== null) {
		let bindings = bindingsByName.get(declared.name) ?? [];
		bindings.push({ ...declared, scope: enclosingTypeScope(node) });
		bindingsByName.set(declared.name, bindings);
		if (declared.alias !== null) aliases.push(declared.alias);
	}

	// SAFETY: Oxlint's visitor keys identify only ESTree child-node properties.
	let fields = node as unknown as Readonly<Record<string, unknown>>;
	for (let key of visitorKeys[node.type]) {
		let value = fields[key];
		if (isNode(value)) {
			collectTypeBindings(value, visitorKeys, bindingsByName, aliases);
			continue;
		}

		if (!Array.isArray(value)) continue;
		for (let child of value) {
			if (isNode(child)) {
				collectTypeBindings(child, visitorKeys, bindingsByName, aliases);
			}
		}
	}
}


/** Collect every lexical type alias and competing type binding in a program. */
export const createTypeAliasEnvironment = (
	program: ESTree.Program,
	visitorKeys: VisitorKeys,
): TypeAliasEnvironment => {
	let cached = environmentsByProgram.get(program);
	if (cached !== undefined) return cached;
	let bindingsByName = new Map<string, TypeBinding[]>(),
     aliases: ESTree.TSTypeAliasDeclaration[] = [];
	collectTypeBindings(program, visitorKeys, bindingsByName, aliases);
	let environment = { aliases, bindingsByName, visitorKeys };
	environmentsByProgram.set(program, environment);
	return environment;
};


function ancestorDistance(ancestor: ESTree.Node, node: ESTree.Node): number | null {
	let current: ESTree.Node | null = node,
     distance = 0;
	while (current !== null) {
		if (current === ancestor) return distance;
		current = current.parent;
		distance += 1;
	}

	return null;
}

function nearestTypeBindings(
	name: string,
	use: ESTree.Node,
	environment: TypeAliasEnvironment,
): readonly TypeBinding[] {
	let candidates = environment.bindingsByName.get(name) ?? [],
     nearestDistance = Number.POSITIVE_INFINITY,
     nearest: TypeBinding[] = [];
	for (let candidate of candidates) {
		let distance = ancestorDistance(candidate.scope, use);
		if (distance === null || distance > nearestDistance) continue;
		if (distance === nearestDistance) {
			nearest.push(candidate);
			continue;
		}

		nearestDistance = distance;
		nearest = [candidate];
	}

	return nearest;
}


/** Resolve the nearest visible alias with this name, respecting lexical shadowing. */
export const visibleTypeAlias = (
	name: string,
	use: ESTree.Node,
	environment: TypeAliasEnvironment,
): ESTree.TSTypeAliasDeclaration | null => {
	if (lexicalTypeParameterNames(use, environment.visitorKeys).has(name)) return null;
	let bindings = nearestTypeBindings(name, use, environment);
	return bindings.length === 1 ? (bindings[0]?.alias ?? null) : null;
};

/** Return whether a local declaration shadows a built-in type at this use. */
export const hasVisibleTypeBinding = (
	name: string,
	use: ESTree.Node,
	environment: TypeAliasEnvironment,
): boolean => {
	return (
		lexicalTypeParameterNames(use, environment.visitorKeys).has(name) ||
		nearestTypeBindings(name, use, environment).length > 0
	);
};


function typeReferenceName(type: ESTree.TSTypeReference): string | null {
	return type.typeName.type === "Identifier" ? type.typeName.name : null;
}

function aliasSubstitutions(
	alias: ESTree.TSTypeAliasDeclaration,
	reference: ESTree.TSTypeReference,
	base: Substitutions,
): Substitutions | null {
	let parameters = alias.typeParameters?.params ?? [],
     arguments_ = reference.typeArguments?.params ?? [],
     next = new Map(base);
	for (let [index, parameter] of parameters.entries()) {
		let explicitArgument = arguments_[index],
      argument = explicitArgument ?? parameter.default;
		if (argument === null || argument === undefined) return null;
		let argumentSubstitutions = explicitArgument === undefined ? next : base;
		next.set(parameter.name.name, {
			substitutions: new Map(argumentSubstitutions),
			type: argument,
		});
	}

	return next;
}


/** Match a type after resolving visible aliases and substituting their type parameters. */
export const resolvedTypeMatches = (
	type: ESTree.TSType,
	environment: TypeAliasEnvironment,
	matcher: ResolvedTypeMatcher,
): boolean => {
	let evaluate = (
		current: ESTree.TSType,
		substitutions: Substitutions,
		resolvingAliases: ReadonlySet<ESTree.TSTypeAliasDeclaration>,
	): boolean => {
		if (current.type === "TSTypeReference") {
			let name = typeReferenceName(current);
			if (name !== null) {
				let substitution = substitutions.get(name);
				if (substitution !== undefined && !current.typeArguments?.params.length) {
					return evaluate(
						substitution.type,
						substitution.substitutions,
						resolvingAliases,
					);
				}

				let alias = visibleTypeAlias(name, current, environment);
				if (alias !== null && !resolvingAliases.has(alias)) {
					let nextSubstitutions = aliasSubstitutions(alias, current, substitutions);
					if (nextSubstitutions !== null) {
						let nextResolving = new Set(resolvingAliases);
						nextResolving.add(alias);
						return evaluate(alias.typeAnnotation, nextSubstitutions, nextResolving);
					}
				}
			}
		}

		return matcher(current, (child) =>
			evaluate(child, substitutions, resolvingAliases),
		);
	};

	return evaluate(type, new Map(), new Set());
};
