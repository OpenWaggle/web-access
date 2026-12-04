import { chmodSync, lstatSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { basename, join } from "node:path";

/** Read, write and enter for the owner; nothing for anyone else. */
const PRIVATE_DIR_MODE = 0o700;
const OTHER_USERS_BITS = 0o077;

/** The folder that stands in for a name that could not be made private, by that name. */
const standIns = new Map<string, string>();

/**
 * A folder for files only the current user may read, at `dir` whenever `dir` can be made private.
 *
 * A fixed name in the system temp folder can be read by another user of a shared machine, and
 * created by them first. So `dir` is used only when it is a real directory this user owns, and it
 * is then closed to everyone else. Anything else at that name (another user's folder, a link, a
 * file) is never written to: a folder made with mkdtemp, which is the user's own and has a name
 * nobody could have taken, stands in for it and is reused.
 *
 * Windows keeps `dir` as it is; its temp folder already belongs to one user.
 */
export async function privateDir(dir: string): Promise<string> {
	if (process.platform === "win32") {
		await mkdir(dir, { recursive: true });
		return dir;
	}
	if (await isOwnPrivateDir(dir)) return dir;

	const standIn = standIns.get(dir);
	if (standIn && (await isOwnPrivateDir(standIn))) return standIn;
	const made = await mkdtemp(join(tmpdir(), `${basename(dir)}-`));
	standIns.set(dir, made);
	return made;
}

/** Makes `dir` when it is missing, and says whether it is now this user's own closed directory. */
async function isOwnPrivateDir(dir: string): Promise<boolean> {
	try {
		await mkdir(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
		// lstat, not stat: a link to a directory is not a directory of the user's own.
		const entry = await lstat(dir);
		if (!entry.isDirectory() || entry.uid !== userInfo().uid) return false;
		if ((entry.mode & OTHER_USERS_BITS) !== 0) await chmod(dir, PRIVATE_DIR_MODE);
		return true;
	} catch {
		// A dangling link, or a path that cannot be made or read.
		return false;
	}
}

/**
 * Whether `dir`, which the caller has made, is a real directory this user owns, closing it to
 * everyone else when it is. For a caller that cannot wait and has no use for a stand-in: whoever
 * owns a folder can swap what is inside it, so a folder that is someone else's, or a link, is left
 * alone and reported. Windows, whose temp folder already belongs to one user, always passes.
 */
export function closeOwnDirSync(dir: string): boolean {
	if (process.platform === "win32") return true;
	try {
		const entry = lstatSync(dir);
		if (!entry.isDirectory() || entry.uid !== userInfo().uid) return false;
		if ((entry.mode & OTHER_USERS_BITS) !== 0) chmodSync(dir, PRIVATE_DIR_MODE);
		return true;
	} catch {
		return false;
	}
}
