import { expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

test("retro configuration defaults on, accepts false beside Jev, and rejects invalid values", async () => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wayfinder-config-"));
	try {
		const module = path.join(directory, "config.ts");
		await fs.copyFile(new URL("config.ts", import.meta.url), module);
		// Load from the temporary install so import.meta.url never targets the user's config.
		const { loadSpecToCodeConfig } = await import(pathToFileURL(module).href);
		for (const [raw, enabled, error] of [
			[{}, true, undefined],
			[{ retro: {} }, true, undefined],
			[{ jev: { enabled: true }, retro: { enabled: false } }, false, undefined],
			[{ retro: { enabled: true } }, true, undefined],
			[{ retro: { enabled: "false" } }, true, '"retro.enabled" must be a boolean'],
			[{ retro: null }, true, '"retro" must be an object'],
			[{ retro: [] }, true, '"retro" must be an object'],
		] as const) {
			await fs.writeFile(path.join(directory, "config.json"), JSON.stringify(raw));
			const loaded = loadSpecToCodeConfig();
			expect(loaded.config.retroEnabled).toBe(enabled);
			if (error) expect(loaded.error).toContain(error);
			else expect(loaded.error).toBeUndefined();
			if ("jev" in raw) expect(loaded.config.jevEnabled).toBe(true);
		}
	} finally {
		await fs.rm(directory, { recursive: true, force: true });
	}
});
