import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const indexUrl = new URL("../index.ts", import.meta.url).href;

const exaResult = { result: { content: [{ type: "text", text: "Title: Exa result\nURL: https://example.com/exa\nText: found by Exa" }] }, jsonrpc: "2.0", id: 1 };
const exaRateLimited = { result: { content: [{ type: "text", text: "" }], _meta: { "ai.exa/rateLimited": true } }, jsonrpc: "2.0", id: 1 };
const braveResult = { web: { results: [{ title: "Brave result", url: "https://example.com/brave", description: "found by Brave" }] } };

/** Answers from `replies`, by service: a status and a body. */
function searchWith(config, replies) {
	const home = mkdtempSync(join(tmpdir(), "pi-web-access-limit-"));
	const child = spawnSync(process.execPath, ["--input-type=module"], {
		input: `
			const replies = ${JSON.stringify(replies)};
			const asked = [];
			globalThis.fetch = async (input) => {
				const url = String(input instanceof Request ? input.url : input);
				const service = url.startsWith("https://mcp.exa.ai/") ? "exa" : url.startsWith("https://api.search.brave.com/") ? "brave" : undefined;
				const reply = replies[service];
				if (!reply) throw new Error("Unexpected fetch " + url);
				asked.push(service);
				if (reply.abort) throw new DOMException("The operation was aborted", "AbortError");
				const body = typeof reply.body === "string" ? reply.body : (service === "exa" ? "data: " + JSON.stringify(reply.body) + "\\n\\n" : JSON.stringify(reply.body));
				return new Response(body, { status: reply.status, headers: { "content-type": service === "exa" ? "text/event-stream" : "application/json" } });
			};
			const module = await import(${JSON.stringify(indexUrl)});
			const tools = new Map();
			const pi = { registerTool(tool) { tools.set(tool.name, tool); }, registerCommand() {}, registerShortcut() {}, on() {}, appendEntry() {}, sendMessage() {} };
			module.createWebAccessExtension({ integrationName: "openwaggle", config: () => (${JSON.stringify(config)}) })(pi);
			const ctx = { modelRegistry: { getAvailable() { return []; }, find() { return undefined; } }, cwd: "", hasUI: false, ui: { notify() {} } };
			// A cancelled search rejects instead of returning a result.
			const result = await tools.get("web_search").execute("call", { query: "q" }, new AbortController().signal, () => {}, ctx).catch((error) => ({ thrown: String(error), details: {} }));
			console.log(JSON.stringify({ queryProviders: result.details.queryProviders, successfulQueries: result.details.successfulQueries, asked, thrown: result.thrown }));
		`,
		encoding: "utf8",
		env: { ...process.env, PI_CODING_AGENT_DIR: home, XDG_CONFIG_HOME: "", HOME: join(home, "home"), USERPROFILE: join(home, "home") },
	});
	assert.equal(child.status, 0, child.stderr);
	return JSON.parse(child.stdout.trim().split("\n").at(-1));
}

const routed = (providers) => ({
	braveApiKey: "brave-key",
	webSearch: { allowedProviders: providers },
	searchRouting: { providers, fallbackOn: ["quota", "transient", "network", "invalid-response", "unsupported"] },
});

test("a service at its limit hands the search to the next one, and the result names both", () => {
	const out = searchWith(routed(["exa", "brave"]), { exa: { status: 429, body: "Too Many Requests" }, brave: { status: 200, body: braveResult } });

	assert.equal(out.successfulQueries, 1);
	assert.deepEqual(out.queryProviders, [{ query: "q", providers: ["brave"], limitReached: ["exa"] }]);
});

test("with no service left, the result names each one that reached its limit, whether it said so with a 429 or a flag", () => {
	const statusLimit = searchWith(routed(["exa"]), { exa: { status: 429, body: "Too Many Requests" } });
	assert.equal(statusLimit.successfulQueries, 0);
	assert.deepEqual(statusLimit.queryProviders, [{ query: "q", providers: [], limitReached: ["exa"] }]);

	const flaggedLimit = searchWith(routed(["exa", "brave"]), { exa: { status: 200, body: exaRateLimited }, brave: { status: 429, body: "{}" } });
	assert.deepEqual(flaggedLimit.queryProviders, [{ query: "q", providers: [], limitReached: ["exa", "brave"] }]);
});

test("a single chosen service at its limit is named as well", () => {
	const out = searchWith({ provider: "brave", braveApiKey: "brave-key", webSearch: { allowedProviders: ["brave"] } }, { brave: { status: 429, body: "{}" } });

	assert.deepEqual(out.queryProviders, [{ query: "q", providers: ["brave"], limitReached: ["brave"] }]);
});

test("a search that fails for another reason names no limit", () => {
	const out = searchWith(routed(["exa", "brave"]), { exa: { status: 503, body: "down" }, brave: { status: 200, body: exaResult } });
	const failed = searchWith(routed(["exa"]), { exa: { status: 503, body: "down" } });

	assert.equal(out.queryProviders[0].limitReached, undefined);
	assert.equal(failed.queryProviders[0].limitReached, undefined);
	assert.equal(failed.successfulQueries, 0);
});

const refusals = [
	["HTTP 403", { status: 403, body: "Forbidden" }],
	["HTTP 404", { status: 404, body: "Not Found" }],
	["an answer with no content", { status: 200, body: { result: { content: [] }, jsonrpc: "2.0", id: 1 } }],
];

test("a service that refuses a search ends the route, as a wrong key should", () => {
	for (const [label, exa] of refusals) {
		const out = searchWith(routed(["exa", "brave"]), { exa, brave: { status: 200, body: braveResult } });

		assert.equal(out.successfulQueries, 0, label);
		assert.deepEqual(out.queryProviders, [{ query: "q", providers: [] }], label);
	}
});

test("fallbackOnAnyFailureFrom moves the route on from any failure of the services it lists, such as one called without a key", () => {
	const config = routed(["exa", "brave"]);
	config.searchRouting.fallbackOnAnyFailureFrom = ["exa"];
	for (const [label, exa] of refusals) {
		const out = searchWith(config, { exa, brave: { status: 200, body: braveResult } });

		assert.equal(out.successfulQueries, 1, label);
		assert.deepEqual(out.queryProviders, [{ query: "q", providers: ["brave"] }], label);
	}
});

test("fallbackOnAnyFailureFrom leaves the other services of the route as they were", () => {
	const config = routed(["brave", "exa"]);
	config.searchRouting.fallbackOnAnyFailureFrom = ["exa"];
	const out = searchWith(config, { brave: { status: 401, body: "{}" }, exa: { status: 200, body: exaResult } });

	assert.equal(out.successfulQueries, 0);
	assert.deepEqual(out.queryProviders, [{ query: "q", providers: [] }]);
});

test("a cancelled search ends the route, even at a service fallbackOnAnyFailureFrom lists", () => {
	const config = routed(["exa", "brave"]);
	config.searchRouting.fallbackOnAnyFailureFrom = ["exa"];
	const out = searchWith(config, { exa: { abort: true }, brave: { status: 200, body: braveResult } });

	assert.deepEqual(out.asked, ["exa"]);
	assert.match(out.thrown ?? "", /abort/i);
});
