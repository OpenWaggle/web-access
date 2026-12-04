// The types of the entry an application that embeds this extension imports (host.ts, index.ts).
// The package ships TypeScript source, which the embedding application's compiler would otherwise
// check under its own options; package.json `types` points it here instead. index.ts checks that
// its export still matches.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** What a host supplies in place of web-search.json and the environment. */
export interface WebAccessHost {
	/** The name sent to services that ask which integration calls them, such as Exa. */
	readonly integrationName: string;
	/**
	 * The settings web-search.json would hold, read again on every config read. A key is its value;
	 * escape one that starts with `$` or `!` with a leading `$`.
	 */
	readonly config: () => Readonly<Record<string, unknown>>;
}

/** The extension with a host's settings in place of web-search.json and the environment. */
export declare function createWebAccessExtension(host: WebAccessHost): (pi: ExtensionAPI) => void;
