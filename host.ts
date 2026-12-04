// The seam an application that embeds this extension uses in place of web-search.json and the
// environment. Launched by Pi, no host is installed and every module reads both as upstream does.
//
// Modules import `existsSync`, `readFileSync` and `process` from here instead of node:fs and the
// global: a read of web-search.json then returns the host's settings, and `process.env` is empty,
// so no key or setting comes from the user's environment. Modules that read the environment only
// for the operating system's paths, child processes or proxy routing keep the global `process`
// (test/host.test.mjs lists them and checks the rest).
import * as fs from "node:fs";
import { basename } from "node:path";

export * from "node:fs";

/** What a host supplies in place of web-search.json and the environment. */
export interface WebAccessHost {
	/** The name sent to services that ask which integration calls them, such as Exa. */
	readonly integrationName: string;
	/**
	 * The settings web-search.json would hold, read again on every config read, so it should be quick. A key is its value;
	 * escape one that starts with `$` or `!` with a leading `$` (credential-source.ts).
	 */
	readonly config: () => Readonly<Record<string, unknown>>;
}

const CONFIG_FILE_NAME = "web-search.json";
const UPSTREAM_INTEGRATION_NAME = "pi-web-access";
const HOSTED_ENVIRONMENT: NodeJS.ProcessEnv = Object.freeze({});

let host: WebAccessHost | undefined;

/** Makes every later config and environment read come from `next`, for the rest of the process. */
export function installWebAccessHost(next: WebAccessHost): void {
	host = next;
}

/**
 * Whether a host supplies the settings. Modules keep their settings for the life of the process
 * only when it does not: a host's settings can change while it runs, and they are read again on
 * every use, so a change applies to the next call.
 */
export function isHosted(): boolean {
	return host !== undefined;
}

export function integrationName(): string {
	return host?.integrationName ?? UPSTREAM_INTEGRATION_NAME;
}

function hostedConfigText(path: fs.PathOrFileDescriptor): string | undefined {
	if (!host || typeof path !== "string" || basename(path) !== CONFIG_FILE_NAME) return undefined;
	return JSON.stringify(host.config());
}

export function existsSync(path: fs.PathLike): boolean {
	return hostedConfigText(String(path)) !== undefined || fs.existsSync(path);
}

export const readFileSync = ((path: fs.PathOrFileDescriptor, options?: fs.ReadFileSyncOptions | BufferEncoding | null) => {
	const text = hostedConfigText(path);
	if (text === undefined) return fs.readFileSync(path, options as fs.ReadFileSyncOptions);
	const encoding = typeof options === "string" ? options : options?.encoding;
	return encoding ? text : Buffer.from(text);
}) as typeof fs.readFileSync;

export const statSync = ((path: fs.PathLike, options?: fs.StatSyncOptions) => {
	const text = hostedConfigText(String(path));
	if (text === undefined) return fs.statSync(path, options);
	// ssrf-protection.ts keys its cache on mtime and size; a hash of the text stands in for the mtime.
	let mtimeMs = 0;
	for (const char of text) mtimeMs = (mtimeMs * 31 + char.charCodeAt(0)) >>> 0;
	return { mtimeMs, size: Buffer.byteLength(text), isFile: () => true, isDirectory: () => false };
}) as typeof fs.statSync;

export const writeFileSync = ((file: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, options?: fs.WriteFileOptions) => {
	if (hostedConfigText(file) !== undefined) {
		throw new Error(`web-search.json is not used: the web search settings belong to ${host?.integrationName}`);
	}
	fs.writeFileSync(file, data, options);
}) as typeof fs.writeFileSync;

/** The global `process`, except that a hosted extension sees an empty environment. */
export const process: NodeJS.Process = new Proxy(globalThis.process, {
	get(target, key) {
		if (key === "env" && host) return HOSTED_ENVIRONMENT;
		return Reflect.get(target, key, target);
	},
});
