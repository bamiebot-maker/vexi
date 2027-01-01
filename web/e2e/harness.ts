import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(E2E_DIR, "../..");
const API_HEALTH = "http://127.0.0.1:4300/api/health";
const API_READY = "http://127.0.0.1:4300/api/ready";
const RPC_URL = "http://127.0.0.1:8545";

let harnessProcess: ChildProcess | null = null;
let harnessOutput = "";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function isApiUp(): Promise<boolean> {
  try {
    const res = await fetch(API_HEALTH, { signal: AbortSignal.timeout(1000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function isRpcUp(): Promise<boolean> {
  try {
    const res = await fetch(RPC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      signal: AbortSignal.timeout(1000),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { result?: unknown };
    return typeof body.result === "string";
  } catch {
    return false;
  }
}

async function isReady(): Promise<boolean> {
  try {
    const res = await fetch(API_READY, { signal: AbortSignal.timeout(1000) });
    if (!res.ok) return false;
    const body = (await res.json()) as { ok?: boolean };
    return body.ok === true;
  } catch {
    return false;
  }
}

function killTree(proc: ChildProcess): void {
  if (!proc.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  try {
    process.kill(-proc.pid, "SIGTERM");
  } catch {
    try {
      proc.kill("SIGTERM");
    } catch {
      // Process already exited.
    }
  }
}

export async function stopHarness(): Promise<void> {
  const proc = harnessProcess;
  harnessProcess = null;
  if (proc && proc.exitCode === null) {
    killTree(proc);
    await Promise.race([
      new Promise<void>((resolve) => proc.once("exit", () => resolve())),
      sleep(5_000),
    ]);
  }

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (!(await isApiUp()) && !(await isRpcUp())) return;
    await sleep(250);
  }
  const status = `api=${await isApiUp()} rpc=${await isRpcUp()}`;
  throw new Error(`The local demo harness did not stop in time (${status}).`);
}

export async function startHarness(): Promise<void> {
  await stopHarness();
  harnessOutput = "";

  const hardhatCli = path.join(REPO_ROOT, "node_modules", "hardhat", "internal", "cli", "bootstrap.js");
  const proc = spawn(
    process.execPath,
    // Artifacts are compiled by serve-vite.mjs before tests start; skipping compile keeps per-test restarts fast.
    [hardhatCli, "test", "--no-compile", "scripts/localDemoServer.ts"],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, FORCE_COLOR: "0" },
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  harnessProcess = proc;

  const append = (chunk: Buffer) => {
    harnessOutput = (harnessOutput + chunk.toString("utf8")).slice(-8_000);
  };
  proc.stdout?.on("data", append);
  proc.stderr?.on("data", append);

  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`The local demo harness exited early.\n${harnessOutput}`);
    }
    if ((await isApiUp()) && (await isRpcUp()) && (await isReady())) {
      return;
    }
    await sleep(350);
  }

  killTree(proc);
  harnessProcess = null;
  throw new Error(`The local demo harness did not become ready in time.\n${harnessOutput}`);
}

export async function waitForBackendDown(): Promise<void> {
  await stopHarness();
}
