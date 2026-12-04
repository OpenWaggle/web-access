import assert from "node:assert/strict";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	statSync,
	symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, test } from "node:test";

const { closeOwnDirSync, privateDir } = await import("../private-dir.ts");

const posix = process.platform !== "win32";
const base = mkdtempSync(join(tmpdir(), "pi-web-access-private-dir-"));
const made = [];
after(() => {
	for (const dir of [base, ...made]) rmSync(dir, { recursive: true, force: true });
});

function mode(path) {
	return statSync(path).mode & 0o777;
}

test("a folder that does not exist yet is made for its owner alone", { skip: !posix }, async () => {
	const dir = join(base, "fresh");
	assert.equal(await privateDir(dir), dir);
	assert.equal(mode(dir), 0o700);
});

test("the user's own folder is closed to other users and kept", { skip: !posix }, async () => {
	const dir = join(base, "open");
	mkdirSync(dir);
	chmodSync(dir, 0o755);
	assert.equal(await privateDir(dir), dir);
	assert.equal(mode(dir), 0o700);
});

test("a name that is not a real directory of the user's is never written to", { skip: !posix }, async () => {
	const elsewhere = join(base, "elsewhere");
	mkdirSync(elsewhere);
	chmodSync(elsewhere, 0o755);
	const link = join(base, "linked");
	symlinkSync(elsewhere, link);

	const dir = await privateDir(link);
	made.push(dir);

	assert.notEqual(dir, link);
	assert.match(basename(dir), /^linked-/);
	assert.equal(mode(dir), 0o700);
	// The folder the name led to is left as it was.
	assert.equal(mode(elsewhere), 0o755);
	// The stand-in is reused, so one extraction after another does not fill the temp folder.
	assert.equal(await privateDir(link), dir);
});

test("closeOwnDirSync closes the user's own folder and refuses anything else", { skip: !posix }, () => {
	const own = join(base, "own-sync");
	mkdirSync(own);
	chmodSync(own, 0o755);
	assert.equal(closeOwnDirSync(own), true);
	assert.equal(mode(own), 0o700);

	const target = join(base, "target-sync");
	mkdirSync(target);
	chmodSync(target, 0o755);
	const link = join(base, "linked-sync");
	symlinkSync(target, link);
	assert.equal(closeOwnDirSync(link), false);
	assert.equal(mode(target), 0o755);

	assert.equal(closeOwnDirSync(join(base, "missing-sync")), false);
});
