import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const indexUrl = new URL("../index.ts", import.meta.url).href;
const youtubeUrl = new URL("../youtube-extract.ts", import.meta.url).href;
const pdfUrl = new URL("../pdf-extract.ts", import.meta.url).href;
const policyUrl = new URL("../retrieval-only.ts", import.meta.url).href;
const POLICY = /blocked by the retrieval-only policy/;

// Every request fails, so a route the policy lets through ends in its own error rather than a result.
const noNetwork = `globalThis.fetch = async (input) => { throw new Error("no network: " + String(input instanceof Request ? input.url : input)); };`;

function child(config, script) {
	const home = mkdtempSync(join(tmpdir(), "pi-web-access-allow-routes-"));
	writeFileSync(join(home, "web-search.json"), JSON.stringify(config) + "\n");
	return spawnSync(process.execPath, ["--input-type=module"], {
		input: `${noNetwork}\nconst attempt = async (work) => { try { return { ok: await work() }; } catch (err) { return { error: err.message }; } };\n${script}`,
		encoding: "utf8",
		env: { ...process.env, PI_CODING_AGENT_DIR: home, XDG_CONFIG_HOME: "", HOME: join(home, "home"), USERPROFILE: join(home, "home") },
	});
}

function output(result) {
	assert.equal(result.status, 0, result.stderr);
	return JSON.parse(result.stdout.trim().split("\n").at(-1));
}

const videoAndPdf = `
	const { extractYouTube } = await import(${JSON.stringify(youtubeUrl)});
	const { extractPDFToMarkdown } = await import(${JSON.stringify(pdfUrl)});
	const video = await attempt(() => extractYouTube("https://www.youtube.com/watch?v=dQw4w9WgXcQ"));
	const pdf = await attempt(() => extractPDFToMarkdown(new ArrayBuffer(8), "https://example.com/a.pdf"));
	console.log(JSON.stringify({ video: video.error ?? "read", pdf: pdf.error ?? "read" }));
`;

test("each route a config allows gets through the policy, and only that route", () => {
	const blocked = output(child({ pdf: { provider: "gemini" }, retrievalOnly: { allowRoutes: [] } }, videoAndPdf));
	assert.match(blocked.video, POLICY);
	assert.match(blocked.pdf, POLICY);

	const video = output(child({ pdf: { provider: "gemini" }, retrievalOnly: { allowRoutes: ["video"] } }, videoAndPdf));
	assert.doesNotMatch(video.video, POLICY);
	assert.match(video.pdf, POLICY);

	const pdf = output(child({ pdf: { provider: "gemini" }, retrievalOnly: { allowRoutes: ["pdf"] } }, videoAndPdf));
	assert.match(pdf.video, POLICY);
	assert.doesNotMatch(pdf.pdf, POLICY);
});

test("an allowed summary route keeps a configured auto-summary, while the policy still hides the workflow choice", () => {
	const search = `
		const tools = new Map();
		(await import(${JSON.stringify(indexUrl)})).default({ registerTool(t) { tools.set(t.name, t); }, registerCommand() {}, registerShortcut() {}, on() {}, appendEntry() {}, sendMessage() {} });
		const tool = tools.get("web_search");
		const result = await tool.execute("call", { query: "q" }, new AbortController().signal, () => {}, undefined);
		console.log(JSON.stringify({ workflowParameter: "workflow" in tool.parameters.properties, text: result.content[0].text }));
	`;
	const config = (allowRoutes) => ({ workflow: "auto-summary", webSearch: { allowedProviders: ["exa"] }, retrievalOnly: { allowRoutes } });

	const allowed = output(child(config(["summary"]), search));
	assert.equal(allowed.workflowParameter, false);
	assert.match(allowed.text, /Auto-summary requires an active extension context/);

	const blocked = output(child(config([]), search));
	assert.doesNotMatch(blocked.text, /Auto-summary/);
});

test("a config naming a route the policy does not know is refused", () => {
	const read = (retrievalOnly) => child({ retrievalOnly }, `
		const { getRetrievalOnlyPolicy } = await import(${JSON.stringify(policyUrl)});
		console.log(JSON.stringify(getRetrievalOnlyPolicy()));
	`);
	assert.deepEqual(output(read({ allowSearchProviders: ["openai"], allowRoutes: ["summary"] })).allowedRoutes, ["summary"]);
	const unknown = read({ allowRoutes: ["answers"] });
	assert.notEqual(unknown.status, 0);
	assert.match(unknown.stderr, /retrievalOnly\.allowRoutes in .* lists "answers"; it may list summary, video and pdf/);
});
