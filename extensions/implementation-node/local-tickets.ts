import * as fs from "node:fs/promises";
import * as path from "node:path";

export interface ManualAcceptance {
	status: "unverified";
	tickets: readonly string[];
}

export async function readManualAcceptance(root: string, slug: string): Promise<ManualAcceptance | undefined> {
	const directory = `.scratch/${slug}/manual`;
	const entries = await fs.readdir(path.join(root, directory), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return undefined;
		throw error;
	});
	if (!entries) return undefined;
	const tickets: string[] = [];
	for (const entry of entries) {
		if (entry.isFile() && entry.name.endsWith(".md")) tickets.push(`${directory}/${entry.name}`);
	}
	return tickets.length ? { status: "unverified", tickets: tickets.sort() } : undefined;
}
