/**
 * Shared command execution utilities for extensions and custom tools.
 */

import { spawn } from "node:child_process";
import { childEnvironment } from "@step-harness/agent-core";
import { waitForChildProcess } from "../utils/child-process.ts";

/**
 * Options for executing shell commands.
 */
export interface ExecOptions {
	/** AbortSignal to cancel the command */
	signal?: AbortSignal;
	/** Timeout in milliseconds */
	timeout?: number;
	/** Working directory */
	cwd?: string;
}

/**
 * Result of executing a shell command.
 */
export interface ExecResult {
	stdout: string;
	stderr: string;
	code: number;
	killed: boolean;
}

/**
 * Execute a shell command and return stdout/stderr/code.
 * Supports timeout and abort signal.
 */
export async function execCommand(
	command: string,
	args: string[],
	cwd: string,
	options?: ExecOptions,
): Promise<ExecResult> {
	return new Promise((resolve) => {
		const proc = spawn(command, args, {
			cwd,
			shell: false,
			stdio: ["ignore", "pipe", "pipe"],
			// An extension runs a user's tool here (an editor, an Electron app, a test runner). The
			// host's own launch mode is not part of that program's contract: inheriting it starts an
			// Electron tool as Node, which exits before doing anything.
			env: childEnvironment(),
		});

		let stdout = "";
		let stderr = "";
		let killed = false;
		let exited = false;
		let timeoutId: NodeJS.Timeout | undefined;
		let forceKillTimer: NodeJS.Timeout | undefined;

		const clearTimers = () => {
			if (timeoutId) {
				clearTimeout(timeoutId);
				timeoutId = undefined;
			}
			if (forceKillTimer) {
				clearTimeout(forceKillTimer);
				forceKillTimer = undefined;
			}
		};

		proc.once("exit", () => {
			exited = true;
			if (forceKillTimer) {
				clearTimeout(forceKillTimer);
				forceKillTimer = undefined;
			}
		});

		const killProcess = () => {
			if (!killed && !exited) {
				killed = true;
				try {
					proc.kill("SIGTERM");
				} catch {
					// Child may already be exiting.
				}
				// Force kill after 5 seconds if SIGTERM doesn't terminate the child
				forceKillTimer = setTimeout(() => {
					if (!exited) {
						try {
							proc.kill("SIGKILL");
						} catch {
							// Child may have exited concurrently.
						}
					}
				}, 5000);
				forceKillTimer.unref?.();
			}
		};

		// Handle abort signal
		if (options?.signal) {
			if (options.signal.aborted) {
				killProcess();
			} else {
				options.signal.addEventListener("abort", killProcess, { once: true });
			}
		}

		// Handle timeout
		if (options?.timeout && options.timeout > 0) {
			timeoutId = setTimeout(() => {
				killProcess();
			}, options.timeout);
		}

		proc.stdout?.on("data", (data) => {
			stdout += data.toString();
		});

		proc.stderr?.on("data", (data) => {
			stderr += data.toString();
		});

		// Wait for process termination without hanging on inherited stdio handles
		// held open by detached descendants.
		waitForChildProcess(proc)
			.then((code) => {
				clearTimers();
				if (options?.signal) {
					options.signal.removeEventListener("abort", killProcess);
				}
				const exitCode = killed ? (code === null || code === 0 ? 1 : code) : (code ?? 1);
				resolve({ stdout, stderr, code: exitCode, killed });
			})
			.catch((_err) => {
				clearTimers();
				if (options?.signal) {
					options.signal.removeEventListener("abort", killProcess);
				}
				resolve({ stdout, stderr, code: 1, killed });
			});
	});
}
