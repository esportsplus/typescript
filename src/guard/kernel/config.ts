import * as NodePath from 'node:path';

import { readGuardConfig } from '../../tsconfig';
import { stripJsonc } from '../../jsonc';

import files from '../loc/files';

import type { Limits } from '../loc/files';
import type {
    AnalyzeConfig,
    ChannelConfig,
    Diagnostic,
    Severity,
} from './types';


// The known channel names. `tsc-guard`'s keys are exactly these; any other key
// is rejected so a typo fails loudly instead of silently disabling a check.
const CHANNEL_NAMES = ['exceptions', 'resources', 'async', 'loc', 'comments', 'complexity', 'crap', 'deadcode', 'duplicates', 'package', 'styles'] as const;

// `file` or `file#export`, the file relative to the project root
const IGNORE_ENTRY = /^[^#]+(?:#[^#]+)?$/;

const SEVERITIES = ['error', 'info', 'off', 'warn'] as const;

const LOC_ENTRY_KEYS = ['error', 'target', 'warn', 'width'] as const;

const LOC_OPTIONAL_KEYS: ReadonlyArray<string> = ['target', 'width'];

const RANK: Readonly<Record<Severity, number>> = { error: 3, info: 1, off: 0, warn: 2 };


type RawConfig = Record<string, unknown>;

// Returns the error message for `value` at config path `at`, or undefined when it is valid
type Validator = (value: unknown, at: string) => string | undefined;


// Keyed by `channel.option`, which also makes the option supported; a bare `channel` key checks the
// channel's options together, after each one passed its own validator
const VALIDATORS: Readonly<Record<string, Validator>> = {
    'comments.block': positive,
    'comments.jsdoc': positive,
    'comments.line': positive,
    'complexity.cognitive': nonNegative,
    'crap.coverage': (value, at) => (typeof value === 'string' && value !== '' ? undefined : `${at} must be a non-empty path`),
    'crap.max': (value, at) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? undefined : `${at} must be a non-negative number`),
    'deadcode.ignore': (value, at) => (Array.isArray(value) && value.every((e) => typeof e === 'string' && IGNORE_ENTRY.test(e))
        ? undefined
        : `${at} must be an array of "file" or "file#export" strings`),
    'duplicates.min': positive,
    'exceptions.report': () => undefined,
    'loc': (options, at) => locOrder({ ...files.DEFAULTS, ...(options as Partial<Limits>) }, at),
    'loc.error': positive,
    'loc.files': locFiles,
    'loc.target': positive,
    'loc.warn': positive,
    'loc.width': positive,
    'loc.widthSeverity': (value, at) => (value === 'error' || value === 'info' || value === 'warn'
        ? undefined
        : `${at} must be "error", "warn", or "info"`),
    'package.maxDependencies': nonNegative,
    'styles.zIndex': (value, at) => (Array.isArray(value) && value.length > 0 && value.every((e) => Number.isInteger(e))
        ? undefined
        : `${at} must be a non-empty array of integers`),
};


function fail(message: string): never {
    throw new Error(`@esportsplus/typescript: analyze config: ${message}`);
}

// A merged `null` (from a deep-merge that deletes an inherited key) reads as an
// absent value at every level.
function absent(value: unknown): boolean {
    return value === undefined || value === null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// One `loc.files` value: `{ target?, warn, error, width? }`, positive integers, limits ordered as `locOrder` requires
function locEntry(limits: unknown, at: string): string | undefined {
    if (!isPlainObject(limits)) {
        return `${at} must be an object { "warn": number, "error": number }`;
    }

    for (let key of Object.keys(limits)) {
        if (!(LOC_ENTRY_KEYS as ReadonlyArray<string>).includes(key)) {
            return `${at}.${key} is not a supported option (expected "target", "warn", "error" and "width")`;
        }
    }

    for (let key of LOC_ENTRY_KEYS) {
        if (LOC_OPTIONAL_KEYS.includes(key) && absent(limits[key])) {
            continue;
        }

        let invalid = positive(limits[key], `${at}.${key}`);

        if (invalid) {
            return invalid;
        }
    }

    return locOrder(limits as Limits, at);
}

// `loc.files`: file pattern -> limits; a `null` value deletes an inherited pattern
function locFiles(files: unknown, at: string): string | undefined {
    if (!isPlainObject(files)) {
        return `${at} must be an object mapping a file pattern to { "warn": number, "error": number }`;
    }

    for (let pattern of Object.keys(files)) {
        if (absent(files[pattern])) {
            continue;
        }

        let invalid = pattern.trim() === ''
            ? `${at} keys must be non-empty file patterns`
            : locEntry(files[pattern], `${at}["${pattern}"]`);

        if (invalid) {
            return invalid;
        }
    }

    return undefined;
}

// `target <= warn < error`: the target may sit at the soft limit, but a warning must come before the error
function locOrder({ error, target, warn }: Limits, at: string): string | undefined {
    if (warn >= error) {
        return `${at}.warn (${warn}) must be less than ${at}.error (${error})`;
    }

    if (!absent(target) && target! > warn) {
        return `${at}.target (${target}) must be at most ${at}.warn (${warn})`;
    }

    return undefined;
}

function nonNegative(value: unknown, at: string): string | undefined {
    return Number.isInteger(value) && (value as number) >= 0 ? undefined : `${at} must be a non-negative integer`;
}

function positive(value: unknown, at: string): string | undefined {
    return Number.isInteger(value) && (value as number) >= 1 ? undefined : `${at} must be a positive integer`;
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

    let options: Record<string, unknown> = {};
    for (let key of Object.keys(raw)) {
        if (key === 'severity' || absent(raw[key])) {
            continue;
        }

        let at = `${name}.${key}`,
            validate = Object.hasOwn(VALIDATORS, at) ? VALIDATORS[at]! : fail(`${at} is not a supported option`),
            invalid = validate(raw[key], at);

        if (invalid) {
            fail(invalid);
        }

        options[key] = raw[key];
    }

    let invalid = VALIDATORS[name]?.(options, name);

    if (invalid) {
        fail(invalid);
    }

    return { options, severity: parseSeverity(raw['severity'], name) };
}

// Turn the raw parsed `tsc-guard` object into a validated, defaulted config.
// Pure — no I/O — so it is directly testable. `projectRoot` anchors the config.
// A present channel defaults to `severity: "error"`; an absent one is "off".
function normalizeConfig(raw: RawConfig, projectRoot: string): AnalyzeConfig {
    if (!isPlainObject(raw)) {
        fail(`root must be a JSON object`);
    }

    for (let key of Object.keys(raw)) {
        if (absent(raw[key])) {
            continue;
        }

        if (!(CHANNEL_NAMES as ReadonlyArray<string>).includes(key)) {
            fail(`unknown channel "${key}" (known: ${CHANNEL_NAMES.join(', ')})`);
        }
    }

    let channels: Record<string, ChannelConfig> = {};
    for (let name of CHANNEL_NAMES) {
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
const parseConfig = (text: string, projectRoot: string): AnalyzeConfig => {
    let parsed: RawConfig;
    try {
        parsed = JSON.parse(stripJsonc(text)) as RawConfig;
    }
    catch (error) {
        fail(`invalid JSONC: ${error instanceof Error ? error.message : String(error)}`);
    }

    return normalizeConfig(parsed, projectRoot);
};

// Validate an already-parsed config object (the merged `tsc-guard` key from
// tsconfig.json) anchored at `projectRoot`.
const configFromObject = (raw: unknown, projectRoot: string): AnalyzeConfig => {
    return normalizeConfig((raw ?? {}) as RawConfig, projectRoot);
};

// A finding's effective level: its own, capped by its channel's configured severity.
const severityOf = (diagnostic: Diagnostic, config: AnalyzeConfig): Severity => {
    let channel = config.channels[diagnostic.channel]?.severity ?? 'error',
        own = diagnostic.severity ?? channel;

    return RANK[own] < RANK[channel] ? own : channel;
};

const loadConfigFromTsconfig = (
    tsconfigPath: string,
): AnalyzeConfig | undefined => {
    let resolved = NodePath.resolve(tsconfigPath),
        guard = readGuardConfig(resolved);
    if (!guard) {
        return undefined;
    }

    return {
        ...configFromObject(guard, NodePath.dirname(resolved)),
        tsconfigPath: resolved,
    };
};


export { configFromObject, loadConfigFromTsconfig, parseConfig, severityOf };
