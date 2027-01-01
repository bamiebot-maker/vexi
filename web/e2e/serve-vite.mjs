import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(WEB_ROOT, "..");
const isWindows = process.platform === "win32";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function killTree(proc) {
  if (!proc || !proc.pid) return;
  if (isWindows) {
    spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  try {
    process.kill(-proc.pid, "SIGTERM");
  } catch {
    try {
      proc.kill("SIGTERM");
    } catch {
      // Already exited.
    }
  }
}

async function apiReady() {
  try {
    const res = await fetch("http://127.0.0.1:4300/api/ready", { signal: AbortSignal.timeout(1000) });
    if (!res.ok) return false;
    return (await res.json()).ok === true;
  } catch {
    return false;
  }
}

async function rpcReady() {
  try {
    const res = await fetch("http://127.0.0.1:8545", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      signal: AbortSignal.timeout(1000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForHarness() {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if ((await apiReady()) && (await rpcReady())) return;
    await sleep(350);
  }
  throw new Error("Harness did not become ready while preparing web/.env.local");
}

async function waitForHarnessDown() {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (!(await apiReady()) && !(await rpcReady())) return;
    await sleep(250);
  }
  throw new Error("The local harness did not stop after preparing .env.local.");
}

let harnessOutput = "";
const hardhatCli = path.join(REPO_ROOT, "node_modules", "hardhat", "internal", "cli", "bootstrap.js");
const vaultArtifact = path.join(REPO_ROOT, "artifacts", "contracts", "VexiVault.sol", "VexiVault.json");
const compileArgs = fs.existsSync(vaultArtifact) ? ["--no-compile"] : [];
const harness = spawn(
  process.execPath,
  [hardhatCli, "test", ...compileArgs, "scripts/localDemoServer.ts"],
  {
    cwd: REPO_ROOT,
    env: { ...process.env, FORCE_COLOR: "0" },
    detached: !isWindows,
    stdio: ["ignore", "pipe", "pipe"],
  }
);
harness.stdout.on("data", (chunk) => {
  harnessOutput = (harnessOutput + chunk.toString("utf8")).slice(-4_000);
});
harness.stderr.on("data", (chunk) => {
  harnessOutput = (harnessOutput + chunk.toString("utf8")).slice(-4_000);
});

try {
  await waitForHarness();
} catch (err) {
  killTree(harness);
  console.error(String(err));
  console.error(harnessOutput);
  process.exit(1);
}
killTree(harness);
await waitForHarnessDown();

const viteBin = path.join(WEB_ROOT, "node_modules", "vite", "bin", "vite.js");
const build = spawnSync(process.execPath, [viteBin, "build"], {
  cwd: WEB_ROOT,
  env: process.env,
  stdio: "inherit",
});
if (build.status !== 0) {
  process.exit(build.status ?? 1);
}

const vite = spawn(process.execPath, [viteBin, "preview", "--host", "127.0.0.1"], {
  cwd: WEB_ROOT,
  env: process.env,
  detached: !isWindows,
  stdio: "inherit",
});

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  killTree(vite);
  setTimeout(() => process.exit(0), 500);
}
process.on("SIGTERM", () => stop());
process.on("SIGINT", () => stop());
vite.on("exit", (code) => {
  if (!stopping) process.exit(code ?? 0);
});
