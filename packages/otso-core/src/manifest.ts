/**
 * The plugin manifest: one JSON shape for every Otso plugin in any language.
 * The written contract is specs/protocols/plugin-manifest.md, and the JSON Schema
 * beside it is generated from the rules checked here.
 */

export const PLUGIN_KINDS = ['source', 'projection', 'store', 'platform', 'preset', 'endpoint', 'syndicator', 'importer', 'notifier', 'auth', 'app-feature'] as const;
export type PluginKind = (typeof PLUGIN_KINDS)[number];

export const SETTING_TYPES = ['string', 'secret', 'url', 'boolean', 'number', 'string[]'] as const;
export type SettingType = (typeof SETTING_TYPES)[number];

export interface SettingSchema {
	type: SettingType;
	title: string;
	description?: string;
	/** A setting is required unless it is optional or has a default. */
	optional?: boolean;
	default?: string | boolean | number | string[];
}

export interface PluginManifest {
	/** Lowercase letters, digits and hyphens, such as `syndicate-bluesky`. */
	id: string;
	kind: PluginKind;
	/** Semantic version of the plugin. */
	version: string;
	/** A short name for settings screens. */
	name?: string;
	description?: string;
	/**
	 * What the plugin may touch, such as `net:bsky.social`, `blob:state`, `posts:write`.
	 * A host refuses a blob store or a network host the plugin did not declare.
	 */
	capabilities: string[];
	settings?: Record<string, SettingSchema>;
	/** What the plugin adds, by contract: `{ "syndicateTo": ["bluesky"] }`, `{ "micropub": ["q=config"] }`. */
	provides?: Record<string, unknown>;
}

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
/** `scope:value`. `net:` takes a host name, `*.host`, or `*` for hosts that come from settings. */
const CAPABILITY = /^(?:net:(?:\*|(?:\*\.)?[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)|blob:[a-z0-9][a-z0-9-]*|posts:(?:read|write)|media:(?:read|write)|secrets:read|events:(?:emit|listen)|cron)$/;
const SETTING_KEY = /^[a-z][A-Za-z0-9]*$/;

function plain(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function settingValueError(schema: SettingSchema, value: unknown): string | undefined {
	switch (schema.type) {
		case 'string': case 'secret': return typeof value === 'string' ? undefined : 'must be text';
		case 'url': {
			if (typeof value !== 'string') return 'must be a URL';
			try { return ['https:', 'http:'].includes(new URL(value).protocol) ? undefined : 'must be an http or https URL'; } catch { return 'must be a URL'; }
		}
		case 'boolean': return typeof value === 'boolean' ? undefined : 'must be true or false';
		case 'number': return typeof value === 'number' && Number.isFinite(value) ? undefined : 'must be a number';
		case 'string[]': return Array.isArray(value) && value.every(item => typeof item === 'string') ? undefined : 'must be a list of text values';
	}
}

/** Every problem with a manifest, in words. An empty list means it is valid. */
export function manifestErrors(value: unknown): string[] {
	const errors: string[] = [];
	if (!plain(value)) return ['manifest must be an object'];
	if (typeof value.id !== 'string' || !ID.test(value.id)) errors.push('id must be lowercase letters, digits and hyphens');
	if (typeof value.kind !== 'string' || !(PLUGIN_KINDS as readonly string[]).includes(value.kind)) errors.push(`kind must be one of ${PLUGIN_KINDS.join(', ')}`);
	if (typeof value.version !== 'string' || !SEMVER.test(value.version)) errors.push('version must be a semantic version such as 1.0.0');
	for (const key of ['name', 'description']) if (value[key] !== undefined && typeof value[key] !== 'string') errors.push(`${key} must be text`);
	if (!Array.isArray(value.capabilities)) errors.push('capabilities must be a list');
	else {
		for (const capability of value.capabilities) if (typeof capability !== 'string' || !CAPABILITY.test(capability)) errors.push(`unknown capability: ${String(capability)}`);
		if (new Set(value.capabilities).size !== value.capabilities.length) errors.push('capabilities must not repeat');
	}
	if (value.settings !== undefined) {
		if (!plain(value.settings)) errors.push('settings must be an object');
		else for (const [key, schema] of Object.entries(value.settings)) {
			if (!SETTING_KEY.test(key)) errors.push(`setting ${key} must be a camelCase name`);
			if (!plain(schema)) { errors.push(`setting ${key} must be an object`); continue; }
			if (typeof schema.type !== 'string' || !(SETTING_TYPES as readonly string[]).includes(schema.type)) { errors.push(`setting ${key} has an unknown type`); continue; }
			if (typeof schema.title !== 'string' || !schema.title.trim()) errors.push(`setting ${key} needs a title`);
			if (schema.description !== undefined && typeof schema.description !== 'string') errors.push(`setting ${key} description must be text`);
			if (schema.optional !== undefined && typeof schema.optional !== 'boolean') errors.push(`setting ${key} optional must be true or false`);
			if (schema.type === 'secret' && schema.default !== undefined) errors.push(`setting ${key} is a secret and cannot have a default`);
			else if (schema.default !== undefined) {
				const problem = settingValueError(schema as unknown as SettingSchema, schema.default);
				if (problem) errors.push(`setting ${key} default ${problem}`);
			}
		}
	}
	if (value.provides !== undefined && !plain(value.provides)) errors.push('provides must be an object');
	for (const key of Object.keys(value)) if (!['id', 'kind', 'version', 'name', 'description', 'capabilities', 'settings', 'provides'].includes(key)) errors.push(`unknown field: ${key}`);
	return errors;
}

export class ManifestError extends Error {
	constructor(public readonly plugin: string, public readonly problems: string[]) {
		super(`Plugin ${plugin}: ${problems.join('; ')}`);
		this.name = 'ManifestError';
	}
}

export function assertManifest(value: unknown): asserts value is PluginManifest {
	const errors = manifestErrors(value);
	if (errors.length) throw new ManifestError(plain(value) && typeof value.id === 'string' ? value.id : 'unknown', errors);
}

/**
 * Checks a plugin's settings against its manifest and fills in defaults.
 * Unknown keys are refused, so a typo in a config file is reported instead of ignored.
 */
export function resolveSettings(manifest: PluginManifest, given: Record<string, unknown> = {}): Record<string, unknown> {
	const schemas = manifest.settings ?? {};
	const problems: string[] = [];
	const resolved: Record<string, unknown> = {};
	for (const key of Object.keys(given)) if (!Object.hasOwn(schemas, key)) problems.push(`unknown setting: ${key}`);
	for (const [key, schema] of Object.entries(schemas)) {
		const value = given[key] ?? schema.default;
		if (value === undefined || (typeof value === 'string' && !value.trim() && schema.type !== 'string')) {
			if (!schema.optional) problems.push(`${key} is required (${schema.title})`);
			continue;
		}
		const problem = settingValueError(schema, value);
		if (problem) problems.push(`${key} ${problem}`);
		else resolved[key] = value;
	}
	if (problems.length) throw new ManifestError(manifest.id, problems);
	return resolved;
}

/** A manifest with secret settings reduced to whether they are set, safe to show in a settings screen. */
export function describeSettings(manifest: PluginManifest, settings: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(manifest.settings ?? {}).flatMap(([key, schema]) =>
		settings[key] === undefined ? [] : [[key, schema.type === 'secret' ? { set: true } : settings[key]]]));
}

/** Whether `host` is covered by one of the manifest's `net:` capabilities. */
export function allowsHost(manifest: PluginManifest, host: string): boolean {
	const name = host.toLowerCase().replace(/\.$/, '');
	return manifest.capabilities.some(capability => {
		if (!capability.startsWith('net:')) return false;
		const pattern = capability.slice(4);
		if (pattern === '*') return true;
		if (pattern.startsWith('*.')) return name.endsWith(pattern.slice(1));
		return name === pattern;
	});
}

/** The manifest contract as JSON Schema (draft 2020-12), for hosts not written in TypeScript. */
export function manifestJsonSchema(): Record<string, unknown> {
	return {
		$schema: 'https://json-schema.org/draft/2020-12/schema',
		$id: 'https://otso.run/schemas/plugin-manifest.v1.json',
		title: 'Otso plugin manifest',
		type: 'object',
		additionalProperties: false,
		required: ['id', 'kind', 'version', 'capabilities'],
		properties: {
			id: { type: 'string', pattern: ID.source },
			kind: { enum: [...PLUGIN_KINDS] },
			version: { type: 'string', pattern: SEMVER.source },
			name: { type: 'string' },
			description: { type: 'string' },
			capabilities: { type: 'array', uniqueItems: true, items: { type: 'string', pattern: CAPABILITY.source } },
			settings: {
				type: 'object',
				propertyNames: { pattern: SETTING_KEY.source },
				additionalProperties: {
					type: 'object',
					additionalProperties: false,
					required: ['type', 'title'],
					properties: {
						type: { enum: [...SETTING_TYPES] },
						title: { type: 'string', minLength: 1 },
						description: { type: 'string' },
						optional: { type: 'boolean' },
						default: { type: ['string', 'boolean', 'number', 'array'] }
					}
				}
			},
			provides: { type: 'object' }
		}
	};
}
