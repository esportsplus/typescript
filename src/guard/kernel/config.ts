import * as NodePath from 'node:path';

import { readGuardConfig } from '../../tsconfig';
import { stripJsonc } from '../../jsonc';

import type {
    AnalyzeConfig,
    ChannelConfig,
    Diagnostic,
    Severity,
} from './types';

// The known channel names. `tsc-guard`'s keys are exactly these; any other key
// is rejected so a typo fails loudly instead of silently disabling a check.
const CHANNEL_NAMES = ['exceptions', 'resources', 'async', 'loc', 'comments', 'complexity', 'crap', 'duplicates'] as const;

const SEVERITIES = ['error', 'info', 'off', 'warn'] as const;

const OPTION_KEYS: Readonly<Record<string, ReadonlyArray<string>>> = {
    async: [],
    comments: ['exclude', 'max'],
    complexity: ['cognitive'],
    crap: ['coverage', 'max'],
    duplicates: ['min'],
    exceptions: ['report'],
    loc: ['files'],
    resources: [],
};

const LIMITS = ['error', 'warn'] as const;

// Option validators by `channel.option`; each returns what the value must be, or undefined when it is valid.
const OPTION_VALUES: Readonly<Record<string, (value: unknown) => string | undefined>> = {
    'complexity.cognitive': (value) => (Number.isInteger(value) && (value as number) >= 0 ? undefined : 'must be a non-negative integer'),
    'crap.coverage': (value) => (typeof value === 'string' && value !== '' ? undefined : 'must be a non-empty path'),
    'crap.max': (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? undefined : 'must be a non-negative number'),
    'duplicates.min': (value) => (Number.isInteger(value) && (value as number) > 0 ? undefined : 'must be a positive integer'),
};

const RANK: Readonly<Record<Severity, number>> = { error: 3, info: 1, off: 0, warn: 2 };

type RawConfig = Record<string, unknown>;

function checkComments(options: Record<string, unknown>): void {
    let { exclude, max } = options;

    if (max !== undefined && !(Number.isInteger(max) && (max as number) >= 1)) {
        fail('comments.max must be a positive integer');
    }

    if (exclude !== undefined && !(Array.isArray(exclude) && exclude.every((e) => e === 'jsdoc'))) {
        fail('comments.exclude must be an array of "jsdoc"');
    }
}

function fail(message: string): never {
    throw new Error(`analyze config: ${message}`);
}

// A merged `null` (from a deep-merge that deletes an inherited key) reads as an
// absent value at every level.
function absent(value: unknown): boolean {
    return value === undefined || value === null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSeverity(value: unknown, channel: string): Severity {
    if (absent(value)) {
        return 'error';
    }
    if (!(SEVERITIES as ReadonlyArray<unknown>).includes(value)) {
        fail(`${channel}.severity must be "error", "warn", "info", or "off"`);
    }
    return value as Severity;
}

function parseChannel(name: string, raw: unknown): ChannelConfig {
    if (!isPlainObject(raw)) {
        fail(`${name} must be an object`);
    }
    const options: Record<string, unknown> = {};
    for (const key of Object.keys(raw)) {
        if (key === 'severity' || absent(raw[key])) {
            continue;
        }
        if (!OPTION_KEYS[name]!.includes(key)) {
            fail(`${name}.${key} is not a supported option`);
        }

        let invalid = OPTION_VALUES[`${name}.${key}`]?.(raw[key]);

        if (invalid) {
            fail(`${name}.${key} ${invalid}`);
        }

        options[key] = raw[key];
    }
    if (name === 'comments') {
        checkComments(options);
    }
    if (name === 'loc' && options['files'] !== undefined) {
        validateLocFiles(options['files']);
    }
    return { options, severity: parseSeverity(raw['severity'], name) };
}

// `loc.files`: file pattern -> `{ warn, error }`, two positive integers with warn below error.
function validateLocFiles(files: unknown): void {
    if (!isPlainObject(files)) {
        fail(`loc.files must be an object mapping a file pattern to { "warn": number, "error": number }`);
    }

    for (let pattern of Object.keys(files)) {
        let at = `loc.files["${pattern}"]`,
            limits = files[pattern];

        if (absent(limits)) {
            continue;
        }

        if (pattern.trim() === '') {
            fail(`loc.files keys must be non-empty file patterns`);
        }

        if (!isPlainObject(limits)) {
            fail(`${at} must be an object { "warn": number, "error": number }`);
        }

        for (let key of Object.keys(limits)) {
            if (!(LIMITS as ReadonlyArray<string>).includes(key)) {
                fail(`${at}.${key} is not a supported option (expected "warn" and "error")`);
            }
        }

        for (let key of LIMITS) {
            let value = limits[key];

            if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
                fail(`${at}.${key} must be a positive integer`);
            }
        }

        let error = limits['error'] as number,
            warn = limits['warn'] as number;

        if (warn >= error) {
            fail(`${at}.warn (${warn}) must be less than ${at}.error (${error})`);
        }
    }
}

// Turn the raw parsed `tsc-guard` object into a validated, defaulted config.
// Pure — no I/O — so it is directly testable. `projectRoot` anchors the config.
// A present channel defaults to `severity: "error"`; an absent one is "off".
function normalizeConfig(raw: RawConfig, projectRoot: string): AnalyzeConfig {
    if (!isPlainObject(raw)) {
        fail(`root must be a JSON object`);
    }
    for (const key of Object.keys(raw)) {
        if (absent(raw[key])) {
            continue;
        }
        if (!(CHANNEL_NAMES as ReadonlyArray<string>).includes(key)) {
            fail(`unknown channel "${key}" (known: ${CHANNEL_NAMES.join(', ')})`);
        }
    }
    const channels: Record<string, ChannelConfig> = {};
    for (const name of CHANNEL_NAMES) {
        channels[name] = absent(raw[name])
            ? { options: {}, severity: 'off' }
            : parseChannel(name, raw[name]);
    }
    return {
        channels,
        projectRoot,
        // Always overridden by loadConfigFromTsconfig with the invoking tsconfig;
        // this default only applies to direct configFromObject/parseConfig use.
        tsconfigPath: NodePath.join(projectRoot, 'tsconfig.json'),
    };
}

// Parse config text (JSONC) into a validated config anchored at `projectRoot`.
function parseConfig(text: string, projectRoot: string): AnalyzeConfig {
    let parsed: RawConfig;
    try {
        parsed = JSON.parse(stripJsonc(text)) as RawConfig;
    } catch (error) {
        fail(`invalid JSONC: ${error instanceof Error ? error.message : String(error)}`);
    }
    return normalizeConfig(parsed, projectRoot);
}

// Validate an already-parsed config object (the merged `tsc-guard` key from
// tsconfig.json) anchored at `projectRoot`.
function configFromObject(raw: unknown, projectRoot: string): AnalyzeConfig {
    return normalizeConfig((raw ?? {}) as RawConfig, projectRoot);
}

// A finding's effective level: its own, capped by its channel's configured severity.
function severityOf(diagnostic: Diagnostic, config: AnalyzeConfig): Severity {
    let channel = config.channels[diagnostic.channel]?.severity ?? 'error',
        own = diagnostic.severity ?? channel;

    return RANK[own] < RANK[channel] ? own : channel;
}

function loadConfigFromTsconfig(
    tsconfigPath: string,
): AnalyzeConfig | undefined {
    const resolved = NodePath.resolve(tsconfigPath);
    const guard = readGuardConfig(resolved);
    if (!guard) {
        return undefined;
    }
    return {
        ...configFromObject(guard, NodePath.dirname(resolved)),
        tsconfigPath: resolved,
    };
}


export { configFromObject, loadConfigFromTsconfig, parseConfig, severityOf };
