import type { Diagnostic } from '../kernel/types';
import type { Manifest } from './manifest';

import manifests from './manifest';


type Checked = {
    diagnostics: Diagnostic[];
    inputs: string[];
};

type Finding = {
    keys: string[];
    message: string;
};

type Rule = (data: Readonly<Record<string, unknown>>) => Finding[];


// A command segment that runs the package's `build` script
const BUILD = /^(?:bun|npm|pnpm|yarn)(?:\s+run)?\s+build$/;

const SEGMENTS = /&&|\|\||;/;

const RULES: ReadonlyArray<Rule> = [
    // ESM only: CommonJS compatibility is never shipped
    (data) => (data['type'] === 'module' ? [] : [{ keys: ['type'], message: '"type" must be "module"; packages are ESM only.' }]),
    (data) => (typeof data['main'] === 'string' && data['main'].endsWith('.cjs')
        ? [{ keys: ['main'], message: `"main" points at CommonJS ("${data['main']}"); packages are ESM only, point it at the built .js entry.` }]
        : []),
    scripts,
    exports,
];


function diagnose(manifest: Manifest, { keys, message }: Finding): Diagnostic {
    return {
        channel: 'package',
        location: manifest.locate(...keys),
        message,
        related: [],
    };
}

// Each object entry of the map (or the map itself, when its keys are conditions) names its types and its runtime file
function exports(data: Readonly<Record<string, unknown>>): Finding[] {
    let map = data['exports'];

    if (!manifests.isRecord(map)) {
        return [];
    }

    let entries: [string[], unknown][] = Object.keys(map).every((key) => key.startsWith('.'))
            ? Object.entries(map).map(([key, entry]) => [['exports', key], entry])
            : [[['exports'], map]],
        findings: Finding[] = [];

    for (let i = 0, n = entries.length; i < n; i++) {
        let [keys, entry] = entries[i]!;

        if (!manifests.isRecord(entry)) {
            continue;
        }

        let missing = [
            ...('types' in entry ? [] : ['"types"']),
            ...('default' in entry || 'import' in entry ? [] : ['"default" (or "import")']),
        ];

        if (missing.length > 0) {
            findings.push({ keys, message: `export "${keys[1] ?? '.'}" has no ${missing.join(' or ')} condition; each entry names its types and its runtime file.` });
        }
    }

    return findings;
}

// With a build, `prepare` (run on install from git and before publish) builds first; a private package is neither
function scripts(data: Readonly<Record<string, unknown>>): Finding[] {
    let scripts = manifests.isRecord(data['scripts']) ? data['scripts'] : {},
        prepare = scripts['prepare'];

    if (data['private'] === true || typeof scripts['build'] !== 'string') {
        return [];
    }

    return typeof prepare === 'string' && prepare.split(SEGMENTS).some((segment) => BUILD.test(segment.trim()))
        ? []
        : [{ keys: ['scripts', 'prepare'], message: '"scripts.prepare" must run the build ("pnpm build").' }];
}


// The project's package.json against the packaging standard; a project without one has nothing to check
const check = (projectRoot: string): Checked => {
    let manifest = manifests.load(projectRoot);

    if (manifest === undefined) {
        return { diagnostics: [], inputs: [`${projectRoot.replace(/\\/g, '/')}/package.json`] };
    }

    let findings: Finding[] = manifest.invalid === undefined
        ? RULES.flatMap((rule) => rule(manifest.data))
        : [{ keys: [], message: manifest.invalid }];

    return { diagnostics: findings.map((finding) => diagnose(manifest, finding)), inputs: [manifest.file] };
};


export default { check };
