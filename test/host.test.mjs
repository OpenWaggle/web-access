import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const root = new URL("..", import.meta.url);
const indexUrl = new URL("../index.ts", import.meta.url).href;

// A user's own setup for the pi command: a web-search.json naming Brave with its key, and keys in the environment.
const userConfig = { provider: "brave", braveApiKey: "file-brave-key", exaApiKey: "file-exa-key" };
const userEnvironment = { EXA_API_KEY: "env-exa-key", BRAVE_API_KEY: "env-brave-key", PI_ALLOW_BROWSER_COOKIES: "1" };

const exaMcpReply = `event: message\ndata: ${JSON.stringify({
	result: { content: [{ type: "text", text: "Title: Exa result\nURL: https://example.com/exa\nText: found by Exa" }] },
	jsonrpc: "2.0",
	id: 1,
})}\n`;

/** Runs one web_search call with the extension built as `factory` names it, and reports every request it sent. */
function searchOnce({ factory, config = userConfig, environment = userEnvironment }) {
	const home = mkdtempSync(join(tmpdir(), "pi-web-access-host-"));
	writeFileSync(join(home, "web-search.json"), JSON.stringify(config));
	const env = { ...process.env, PI_CODING_AGENT_DIR: home, XDG_CONFIG_HOME: "", HOME: join(home, "home"), USERPROFILE: join(home, "home"), ...environment };
	const child = spawnSync(process.execPath, ["--input-type=module"], {
		input: `
			const requests = [];
			globalThis.fetch = async (url, init = {}) => {
				const headers = Object.fromEntries(new Headers(init.headers).entries());
				requests.push({ url: String(url), headers });
				if (String(url).startsWith("https://mcp.exa.ai/")) {
					return new Response(${JSON.stringify(exaMcpReply)}, { status: 200, headers: { "content-type": "text/event-stream" } });
				}
				if (String(url).startsWith("https://api.exa.ai/")) {
					return new Response(JSON.stringify({ results: [{ title: "Exa result", url: "https://example.com/exa", highlights: ["found by Exa"] }] }), { status: 200 });
				}
				return new Response(JSON.stringify({ web: { results: [{ title: "Brave result", url: "https://example.com/brave", description: "found by Brave" }] } }), { status: 200 });
			};
			const module = await import(${JSON.stringify(indexUrl)});
			const tools = new Map();
			const pi = { registerTool(tool) { tools.set(tool.name, tool); }, registerCommand() {}, registerShortcut() {}, on() {}, appendEntry() {}, sendMessage() {} };
			${factory}(pi);
			const ctx = { modelRegistry: { getAvailable() { return []; }, find() { return undefined; } }, cwd: "", hasUI: false, ui: { notify() {} } };
			const result = await tools.get("web_search").execute("call", { query: "q" }, new AbortController().signal, () => {}, ctx);
			console.log(JSON.stringify({ requests, providers: result.details.queryProviders, text: result.content[0].text }));
		`,
		encoding: "utf8",
		env,
	});
	assert.equal(child.status, 0, child.stderr);
	return { ...JSON.parse(child.stdout.trim()), home };
}

const hosted = (config) => `module.createWebAccessExtension({ integrationName: "openwaggle", config: () => (${JSON.stringify(config)}) })`;

test("a host's settings replace web-search.json and the environment, and Exa is told the host's name", () => {
	const { requests, providers } = searchOnce({ factory: hosted({ webSearch: { allowedProviders: ["exa"] } }) });

	assert.deepEqual(requests.map(({ url }) => new URL(url).origin), ["https://mcp.exa.ai"]);
	assert.equal(requests[0].headers["x-exa-source"], "openwaggle");
	assert.deepEqual(providers, [{ query: "q", providers: ["exa"] }]);
});

test("a key the host supplies reaches Exa in place of the environment's", () => {
	const { requests } = searchOnce({ factory: hosted({ exaApiKey: "host-exa-key", webSearch: { allowedProviders: ["exa"] } }) });

	assert.deepEqual(requests.map(({ url }) => url), ["https://api.exa.ai/search"]);
	assert.equal(requests[0].headers["x-api-key"], "host-exa-key");
	assert.equal(requests[0].headers["x-exa-integration"], "openwaggle");
});

test("launched by pi, the extension still reads web-search.json and the environment", () => {
	const { requests, providers } = searchOnce({ factory: "module.default" });

	assert.equal(new URL(requests[0].url).origin, "https://api.search.brave.com");
	assert.equal(requests[0].headers["x-subscription-token"], "env-brave-key");
	assert.deepEqual(providers, [{ query: "q", providers: ["brave"] }]);
});

test("a hosted extension never writes web-search.json", () => {
	const home = mkdtempSync(join(tmpdir(), "pi-web-access-host-write-"));
	writeFileSync(join(home, "web-search.json"), JSON.stringify(userConfig));
	const env = { ...process.env, PI_CODING_AGENT_DIR: home, XDG_CONFIG_HOME: "", HOME: join(home, "home"), USERPROFILE: join(home, "home") };
	const child = spawnSync(process.execPath, ["--input-type=module"], {
		input: `
			const module = await import(${JSON.stringify(indexUrl)});
			const commands = new Map();
			const pi = { registerTool() {}, registerCommand(name, command) { commands.set(name, command); }, registerShortcut() {}, on() {}, sendMessage() {} };
			module.createWebAccessExtension({ integrationName: "openwaggle", config: () => ({}) })(pi);
			const notices = [];
			await commands.get("curator").handler("off", { hasUI: true, ui: { notify(message, type) { notices.push({ message, type }); } } });
			console.log(JSON.stringify(notices));
		`,
		encoding: "utf8",
		env,
	});
	assert.equal(child.status, 0, child.stderr);
	assert.deepEqual(JSON.parse(readFileSync(join(home, "web-search.json"), "utf8")), userConfig);
	const notices = JSON.parse(child.stdout.trim());
	assert.equal(notices[0].type, "error");
	assert.match(notices[0].message, /settings belong to openwaggle/);
});

test("a hosted extension reads no browser cookies, whatever the environment says", () => {
	const home = mkdtempSync(join(tmpdir(), "pi-web-access-host-cookies-"));
	writeFileSync(join(home, "web-search.json"), JSON.stringify({ allowBrowserCookies: true }));
	const env = { ...process.env, PI_CODING_AGENT_DIR: home, XDG_CONFIG_HOME: "", PI_ALLOW_BROWSER_COOKIES: "1" };
	const child = spawnSync(process.execPath, ["--input-type=module"], {
		input: `
			const { installWebAccessHost } = await import(${JSON.stringify(new URL("../host.ts", import.meta.url).href)});
			const { isBrowserCookieAccessAllowed } = await import(${JSON.stringify(new URL("../gemini-web-config.ts", import.meta.url).href)});
			const before = isBrowserCookieAccessAllowed();
			installWebAccessHost({ integrationName: "openwaggle", config: () => ({}) });
			console.log(JSON.stringify({ before, hosted: isBrowserCookieAccessAllowed() }));
		`,
		encoding: "utf8",
		env,
	});
	assert.equal(child.status, 0, child.stderr);
	assert.deepEqual(JSON.parse(child.stdout.trim()), { before: true, hosted: false });
});

test("a hosted extension reads the host's settings again on every use, so a change applies to the next search", () => {
	const home = mkdtempSync(join(tmpdir(), "pi-web-access-host-change-"));
	const env = { ...process.env, PI_CODING_AGENT_DIR: home, XDG_CONFIG_HOME: "" };
	const child = spawnSync(process.execPath, ["--input-type=module"], {
		input: `
			const { installWebAccessHost } = await import(${JSON.stringify(new URL("../host.ts", import.meta.url).href)});
			const { hasExaApiKey } = await import(${JSON.stringify(new URL("../exa.ts", import.meta.url).href)});
			const { getAllowedSearchProviders } = await import(${JSON.stringify(new URL("../gemini-search.ts", import.meta.url).href)});
			const { getRetrievalOnlyPolicy } = await import(${JSON.stringify(new URL("../retrieval-only.ts", import.meta.url).href)});
			let settings = { webSearch: { allowedProviders: ["exa"] } };
			installWebAccessHost({ integrationName: "openwaggle", config: () => settings });
			const before = { key: hasExaApiKey(), allowed: getAllowedSearchProviders(), policy: getRetrievalOnlyPolicy().enabled };
			settings = { exaApiKey: "saved-later", webSearch: { allowedProviders: ["brave", "exa"] }, retrievalOnly: true };
			const after = { key: hasExaApiKey(), allowed: getAllowedSearchProviders(), policy: getRetrievalOnlyPolicy().enabled };
			console.log(JSON.stringify({ before, after }));
		`,
		encoding: "utf8",
		env,
	});
	assert.equal(child.status, 0, child.stderr);
	assert.deepEqual(JSON.parse(child.stdout.trim()), {
		before: { key: false, allowed: ["exa"], policy: false },
		after: { key: true, allowed: ["brave", "exa"], policy: true },
	});
});

// A module that keeps its settings for the life of the process says why it may (host.ts, configCached).
test("every module that keeps its settings reads them again while hosted", () => {
	const offenders = [];
	for (const file of readdirSync(root).filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts") && name !== "host.ts")) {
		const source = readFileSync(new URL(file, root), "utf8");
		for (const match of source.matchAll(/^\s*if \((cached\w*)\) return \1;/gm)) {
			if (match[1] !== "cachedWebSearchConfigDir" && file !== "chrome-cookies.ts") offenders.push(`${file}: ${match[0].trim()}`);
		}
	}
	assert.deepEqual(offenders, []);
});

// Files that read the environment only for the operating system's paths, child processes or proxy routing.
const READS_SYSTEM_ENVIRONMENT = new Set(["chrome-cookies.ts", "credential-source.ts", "github-extract.ts", "github-issue-pr.ts", "ssrf-protection.ts", "storage.ts"]);

test("every module reads web-search.json and the environment's settings through host.ts", () => {
	const offenders = [];
	for (const file of readdirSync(root).filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts") && name !== "host.ts")) {
		const source = readFileSync(new URL(file, root), "utf8");
		const namesConfigFile = /\b(?:getWebSearchConfigPath|[A-Z_]*CONFIG_PATH)\b/.test(source);
		if (namesConfigFile && /import \{[^}]*\b(?:readFileSync|existsSync|statSync|writeFileSync)\b[^}]*\} from "node:fs"/.test(source)) offenders.push(`${file}: config read through node:fs`);
		if (/process\.env\b/.test(source) && !READS_SYSTEM_ENVIRONMENT.has(file) && !/import \{[^}]*\bprocess\b[^}]*\} from "\.\/host\.ts"/.test(source)) offenders.push(`${file}: process.env without host.ts`);
	}
	assert.deepEqual(offenders, []);
});
