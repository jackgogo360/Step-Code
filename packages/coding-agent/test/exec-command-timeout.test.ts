import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { execCommand } from "../src/core/exec.ts";

afterEach(() => {
	vi.useRealTimers();
});

test("returns a non-zero exit code when timed out", async () => {
	const result = await execCommand(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], process.cwd(), {
		timeout: 50,
	});
	expect(result.killed).toBe(true);
	expect(result.code).not.toBe(0);
});

test("returns a non-zero exit code when aborted via AbortSignal", async () => {
	const controller = new AbortController();
	setTimeout(() => controller.abort(), 50);
	const result = await execCommand(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], process.cwd(), {
		signal: controller.signal,
	});
	expect(result.killed).toBe(true);
	expect(result.code).not.toBe(0);
});

test("escalates to SIGKILL when a process ignores SIGTERM", async () => {
	const dir = await mkdtemp(join(tmpdir(), "step-exec-sigkill-"));
	const readyFile = join(dir, "ready");
	const sigtermFile = join(dir, "sigterm");
	try {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const pending = execCommand(
			process.execPath,
			[
				"-e",
				`const fs = require('node:fs');
process.on('SIGTERM', () => { fs.writeFileSync(${JSON.stringify(sigtermFile)}, '1'); });
fs.writeFileSync(${JSON.stringify(readyFile)}, '1');
setInterval(() => {}, 1000);`,
			],
			dir,
			{ timeout: 50 },
		);

		while (!existsSync(readyFile)) {
			await new Promise((resolve) => setImmediate(resolve));
		}

		await vi.advanceTimersByTimeAsync(50);
		while (!existsSync(sigtermFile)) {
			await new Promise((resolve) => setImmediate(resolve));
		}
		await vi.advanceTimersByTimeAsync(5000);

		const result = await pending;
		expect(result.killed).toBe(true);
		expect(result.code).not.toBe(0);
		expect(existsSync(sigtermFile)).toBe(true);
	} finally {
		vi.useRealTimers();
		await rm(dir, { recursive: true, force: true });
	}
});
