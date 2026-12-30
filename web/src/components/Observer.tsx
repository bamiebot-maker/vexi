import { useEffect, useRef, useState } from "react";
import { Contract, JsonRpcProvider, getAddress, isAddress, type Log } from "ethers";
import { chainConfig } from "../lib/config";
import {
  VAULT_ABI,
  categoryForEvent,
  computePrivacyBadges,
  handleReadsForEvent,
  stringifyArg,
  vaultInterface,
  type EventCategory,
} from "../lib/chain";
import { formatBlockTime, formatClockTime, shortenHex } from "../lib/format";

interface ObservedArg {
  name: string;
  value: string;
}

interface ObservedHandle {
  label: string;
  fn: "balanceOf" | "dailyCapOf";
  hash: string;
  handle: string | null;
}

interface ObservedEvent {
  id: string;
  name: string;
  category: EventCategory;
  txHash: string;
  txStatus: "SUCCESS (1)" | "REVERTED (0)" | "UNKNOWN";
  blockNumber: number;
  logIndex: number;
  timestamp: number | null;
  args: ObservedArg[];
  handles: ObservedHandle[];
}

interface RawParsed {
  log: Log;
  name: string;
  category: EventCategory;
  args: ObservedArg[];
  hashes: { from?: string; to?: string; phone?: string };
}

type Phase = "loading" | "live" | "disconnected" | "no-contract" | "unconfigured";

interface Snapshot {
  phase: Phase;
  error: string | null;
  chainId: number | null;
  blockNumber: number | null;
  paused: boolean | null;
  operator: string | null;
  events: ObservedEvent[];
  updatedAt: number | null;
  noContractReason: string | null;
}

const MAX_EVENTS = 30;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function parseLogs(logs: Log[]): RawParsed[] {
  const parsed: RawParsed[] = [];
  for (const log of logs) {
    let decoded;
    try {
      decoded = vaultInterface.parseLog({ topics: [...log.topics], data: log.data });
    } catch {
      continue;
    }
    if (!decoded) continue;

    const args: ObservedArg[] = [];
    const hashes: { from?: string; to?: string; phone?: string } = {};
    decoded.fragment.inputs.forEach((input, index) => {
      const value = stringifyArg(decoded.args[index]);
      args.push({ name: input.name, value });
      if (input.name === "fromHash") hashes.from = value;
      if (input.name === "toHash") hashes.to = value;
      if (input.name === "phoneHash") hashes.phone = value;
    });

    parsed.push({
      log,
      name: decoded.name,
      category: categoryForEvent(decoded.name),
      args,
      hashes,
    });
  }
  return parsed;
}

const initialSnapshot: Snapshot = {
  phase: chainConfig.configured ? "loading" : "unconfigured",
  error: null,
  chainId: null,
  blockNumber: null,
  paused: null,
  operator: null,
  events: [],
  updatedAt: null,
  noContractReason: null,
};

const PHASE_LABEL: Record<Phase, string> = {
  loading: "Connecting",
  live: "RPC connected",
  disconnected: "Disconnected",
  "no-contract": "Not deployed",
  unconfigured: "Not configured",
};

export function Observer() {
  const [snapshot, setSnapshot] = useState<Snapshot>(initialSnapshot);
  const [reloadKey, setReloadKey] = useState(0);
  const handleCache = useRef<Map<string, string | null>>(new Map());
  const receiptCache = useRef<Map<string, "SUCCESS (1)" | "REVERTED (0)" | "UNKNOWN">>(new Map());

  useEffect(() => {
    if (!chainConfig.configured || !chainConfig.mode || !chainConfig.chainId) return;
    const expectedChainId = chainConfig.chainId;

    let stopped = false;
    let timer: number | undefined;
    let provider: JsonRpcProvider | null = null;

    const tick = async () => {
      try {
        if (!provider) provider = new JsonRpcProvider(chainConfig.rpcUrl);
        const network = await withTimeout(provider.getNetwork(), 8000, "RPC connection timed out.");
        const chainId = Number(network.chainId);
        if (chainId !== expectedChainId) {
          throw new Error(
            `RPC reports chain ${chainId}, but ${chainConfig.label} expects chain ${expectedChainId}.`
          );
        }
        const blockNumber = await withTimeout(provider.getBlockNumber(), 8000, "Block number request timed out.");

        if (!chainConfig.vaultAddress) {
          if (!stopped) {
            setSnapshot((prev) => ({
              ...prev,
              phase: "no-contract",
              error: null,
              chainId,
              blockNumber,
              noContractReason: "Contract not deployed yet. VITE_VAULT_ADDRESS is empty.",
              updatedAt: Date.now(),
            }));
          }
          return;
        }

        if (!isAddress(chainConfig.vaultAddress)) {
          if (!stopped) {
            setSnapshot((prev) => ({
              ...prev,
              phase: "no-contract",
              error: null,
              chainId,
              blockNumber,
              noContractReason: "VITE_VAULT_ADDRESS is not a valid address.",
              updatedAt: Date.now(),
            }));
          }
          return;
        }

        const address = getAddress(chainConfig.vaultAddress);
        const code = await withTimeout(provider.getCode(address), 8000, "Contract code request timed out.");
        if (!code || code === "0x") {
          if (!stopped) {
            setSnapshot((prev) => ({
              ...prev,
              phase: "no-contract",
              error: null,
              chainId,
              blockNumber,
              noContractReason: "Contract not deployed yet. There is no contract code at the configured address.",
              updatedAt: Date.now(),
            }));
          }
          return;
        }

        const contract = new Contract(address, VAULT_ABI, provider);
        const [paused, operator] = await Promise.all([
          withTimeout(contract.paused() as Promise<boolean>, 8000, "Contract read timed out."),
          withTimeout(contract.operator() as Promise<string>, 8000, "Contract read timed out."),
        ]);

        // Public BSC Testnet RPC rejects eth_getLogs ranges >5,000 blocks; bound the query window.
        const fromBlock =
          chainConfig.mode === "bscTestnet"
            ? Math.max(chainConfig.deploymentBlock, Math.max(0, blockNumber - 4000))
            : chainConfig.deploymentBlock;

        const logs = await withTimeout(
          provider.getLogs({ address, fromBlock, toBlock: "latest" }),
          12000,
          "Event log request timed out."
        );

        const parsed = parseLogs(logs).slice(-MAX_EVENTS).reverse();

        const blockTimes = new Map<number, number | null>();
        const blockNumbers = Array.from(new Set(parsed.map((item) => item.log.blockNumber)));
        await Promise.all(
          blockNumbers.map(async (blockNo) => {
            try {
              const block = await withTimeout(
                provider!.getBlock(blockNo),
                6000,
                "Block timestamp request timed out."
              );
              blockTimes.set(blockNo, block ? Number(block.timestamp) : null);
            } catch {
              blockTimes.set(blockNo, null);
            }
          })
        );

        const uniqueTxHashes = Array.from(new Set(parsed.map((item) => item.log.transactionHash)));
        await Promise.all(
          uniqueTxHashes.map(async (txHash) => {
            const key = `${chainId}:${txHash}`;
            if (receiptCache.current.has(key)) return;
            try {
              const receipt = await withTimeout(
                provider!.getTransactionReceipt(txHash),
                6000,
                "Receipt request timed out."
              );
              const status =
                receipt?.status === 1
                  ? "SUCCESS (1)"
                  : receipt?.status === 0
                    ? "REVERTED (0)"
                    : "UNKNOWN";
              receiptCache.current.set(key, status);
            } catch {
              receiptCache.current.set(key, "UNKNOWN");
            }
          })
        );

        const enrichment = await Promise.all(
          parsed.map(async (item): Promise<ObservedEvent> => {
            const reads = handleReadsForEvent(item.name, item.hashes);
            const handles = await Promise.all(
              reads.map(async (read): Promise<ObservedHandle> => {
                const key = `${chainId}:${address}:${read.fn}:${read.hash}:${item.log.blockNumber}`;
                if (!handleCache.current.has(key)) {
                  try {
                    const contractAtBlock = new Contract(address, VAULT_ABI, provider!);
                    const fn = contractAtBlock.getFunction(read.fn);
                    const value = (await withTimeout(
                      fn(read.hash, { blockTag: item.log.blockNumber }) as Promise<string>,
                      5000,
                      "Ciphertext handle read timed out."
                    )) as string;
                    handleCache.current.set(key, typeof value === "string" ? value : String(value));
                  } catch {
                    handleCache.current.set(key, null);
                  }
                }
                return { ...read, handle: handleCache.current.get(key) ?? null };
              })
            );

            return {
              id: `${item.log.transactionHash}-${item.log.index}`,
              name: item.name,
              category: item.category,
              txHash: item.log.transactionHash,
              txStatus: receiptCache.current.get(`${chainId}:${item.log.transactionHash}`) ?? "UNKNOWN",
              blockNumber: item.log.blockNumber,
              logIndex: item.log.index,
              timestamp: blockTimes.get(item.log.blockNumber) ?? null,
              args: item.args,
              handles,
            };
          })
        );

        if (!stopped) {
          setSnapshot({
            phase: "live",
            error: null,
            chainId,
            blockNumber,
            paused: Boolean(paused),
            operator: operator ?? null,
            events: enrichment,
            updatedAt: Date.now(),
            noContractReason: null,
          });
        }
      } catch (err) {
        if (!stopped) {
          provider?.destroy();
          provider = null;
          const message = err instanceof Error ? err.message : "Could not read the chain.";
          setSnapshot((prev) => ({
            ...prev,
            phase: prev.phase === "live" ? "live" : "disconnected",
            error: message,
          }));
        }
      } finally {
        if (!stopped) {
          timer = window.setTimeout(() => void tick(), 4000);
        }
      }
    };

    void tick();

    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
      provider?.destroy();
    };
  }, [reloadKey]);

  const refresh = () => setReloadKey((value) => value + 1);
  const isLive = snapshot.phase === "live";
  const contractAddress = chainConfig.vaultAddress;

  return (
    <section className="observer" aria-labelledby="observer-title">
      <div className="pane-heading">
        <span className="pane-index mono">02</span>
        <div className="pane-heading-text">
          <h2 id="observer-title">Public Observer</h2>
          <p>What anyone can read directly from the chain.</p>
        </div>
        <span className={`conn-pill conn-${snapshot.phase}`}>
          <i aria-hidden="true" />
          {PHASE_LABEL[snapshot.phase]}
        </span>
      </div>

      {snapshot.phase === "unconfigured" ? (
        <div className="obs-state">
          <h3>Chain not configured</h3>
          <p>The observer needs chain settings from the web app environment.</p>
          <ul className="obs-issue-list mono">
            {chainConfig.issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
          <p className="obs-state-muted">
            Set these values in <code>web/.env.local</code>. See <code>web/.env.example</code>.
          </p>
        </div>
      ) : null}

      {snapshot.phase === "loading" ? (
        <div className="obs-state" role="status">
          <h3>Connecting to RPC…</h3>
          <p className="mono obs-url">{chainConfig.rpcUrl}</p>
        </div>
      ) : null}

      {snapshot.phase === "disconnected" ? (
        <div className="obs-state" role="alert">
          <h3>Chain connection failed</h3>
          <p>{snapshot.error ?? "The configured RPC did not respond."}</p>
          <p className="mono obs-url">{chainConfig.rpcUrl}</p>
          <button type="button" className="button button-outline button-small" onClick={refresh}>
            Retry connection
          </button>
        </div>
      ) : null}

      {snapshot.phase === "no-contract" ? (
        <div className="obs-state">
          <h3>Contract not deployed yet</h3>
          <p>{snapshot.noContractReason ?? "No VEXI vault contract exists at the configured address."}</p>
          <dl className="obs-inline-meta">
            <div>
              <dt>Mode</dt>
              <dd>{chainConfig.label}</dd>
            </div>
            <div>
              <dt>RPC chain</dt>
              <dd className="mono">{snapshot.chainId ?? "—"}</dd>
            </div>
            <div>
              <dt>Block</dt>
              <dd className="mono">{snapshot.blockNumber !== null ? `#${snapshot.blockNumber}` : "—"}</dd>
            </div>
            <div>
              <dt>Configured address</dt>
              <dd className="mono">{contractAddress || "(empty)"}</dd>
            </div>
          </dl>
          <button type="button" className="button button-outline button-small" onClick={refresh}>
            Check again
          </button>
        </div>
      ) : null}

      {isLive ? (
        <div className="obs-live">
          {snapshot.error ? (
            <div className="obs-banner" role="status">
              Connection issue: {snapshot.error}. Showing the last successful read
              {snapshot.updatedAt ? ` from ${formatClockTime(snapshot.updatedAt)}` : ""}.
            </div>
          ) : null}

          <dl className="obs-meta">
            <div>
              <dt>Chain mode</dt>
              <dd>{chainConfig.label}</dd>
            </div>
            <div>
              <dt>Chain ID</dt>
              <dd className="mono">{snapshot.chainId ?? "—"}</dd>
            </div>
            <div>
              <dt>Latest block</dt>
              <dd className="mono">{snapshot.blockNumber !== null ? `#${snapshot.blockNumber}` : "—"}</dd>
            </div>
            <div>
              <dt>Last read</dt>
              <dd className="mono">{snapshot.updatedAt ? formatClockTime(snapshot.updatedAt) : "—"}</dd>
            </div>
            <div className="obs-meta-wide">
              <dt>Vault contract</dt>
              <dd className="mono obs-wrap">{contractAddress}</dd>
            </div>
            <div className="obs-meta-wide">
              <dt>RPC</dt>
              <dd className="mono obs-wrap">{chainConfig.rpcUrl}</dd>
            </div>
            <div>
              <dt>Vault paused</dt>
              <dd>{snapshot.paused === null ? "—" : snapshot.paused ? "Yes" : "No"}</dd>
            </div>
            <div className="obs-meta-wide">
              <dt>Operator</dt>
              <dd className="mono obs-wrap">{snapshot.operator ?? "—"}</dd>
            </div>
          </dl>

          <ul className="privacy-strip" aria-label="Computed privacy verification from observed chain data">
            {computePrivacyBadges(snapshot.events).map((badge) => (
              <li key={badge.id} data-verified={badge.verified ? "true" : "false"}>
                {badge.label}
              </li>
            ))}
          </ul>

          <div className="feed-head">
            <div>
              <h3>On-chain events</h3>
              <p className="feed-sub mono">
                from block {chainConfig.deploymentBlock} · latest {snapshot.events.length} of up to {MAX_EVENTS}
              </p>
            </div>
            <button type="button" className="button button-dark button-small" onClick={refresh}>
              Refresh
            </button>
          </div>

          {snapshot.events.length === 0 ? (
            <div className="obs-empty">
              <p>Connected. No VEXI vault events found from block {chainConfig.deploymentBlock} to latest.</p>
              <p className="obs-state-muted">Run an action in the simulator. New events appear here after the chain confirms them.</p>
            </div>
          ) : (
            <ol className="event-list">
              {snapshot.events.map((event) => (
                <li key={event.id} className={`event-item event-${event.category}`}>
                  <details>
                    <summary>
                      <span className="event-type">{event.name}</span>
                      <span className="event-summary-meta mono">
                        {event.txStatus} · #{event.blockNumber} ·{" "}
                        {event.timestamp !== null ? formatBlockTime(event.timestamp) : "time unavailable"}
                      </span>
                      <span className="event-summary-tx mono">{shortenHex(event.txHash, 12, 8)}</span>
                    </summary>
                    <div className="event-detail">
                      <dl>
                        <div>
                          <dt>On-chain status</dt>
                          <dd className="mono">
                            {event.txStatus}
                            {event.name === "Transferred"
                              ? " (silent 0-transfers on over-cap / low balance also return SUCCESS)"
                              : ""}
                          </dd>
                        </div>
                        <div>
                          <dt>Transaction</dt>
                          <dd>
                            <code className="obs-wrap">{event.txHash}</code>
                            {chainConfig.explorerBase ? (
                              <a
                                className="event-link"
                                href={`${chainConfig.explorerBase}/tx/${event.txHash}`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                View on BscScan ↗
                              </a>
                            ) : (
                              <span className="event-local mono">local chain · no explorer link</span>
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt>Block</dt>
                          <dd className="mono">
                            #{event.blockNumber} · log {event.logIndex} ·{" "}
                            {event.timestamp !== null ? formatBlockTime(event.timestamp) : "time unavailable"}
                          </dd>
                        </div>
                        {event.args.map((arg) => (
                          <div key={`${event.id}-${arg.name}`}>
                            <dt>{arg.name}</dt>
                            <dd>
                              <code className="obs-wrap">{arg.value}</code>
                            </dd>
                          </div>
                        ))}
                      </dl>

                      {event.handles.length > 0 ? (
                        <div className="handle-block">
                          <span className="field-label">Ciphertext handles · read at block #{event.blockNumber}</span>
                          {event.handles.map((handle) => (
                            <div className="handle-row" key={`${event.id}-${handle.label}`}>
                              <span className="handle-label mono">{handle.label}</span>
                              <code className="handle-value obs-wrap">
                                {handle.handle ?? "handle unavailable"}
                              </code>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </details>
                </li>
              ))}
            </ol>
          )}

          <p className="obs-footnote">
            The observer reads the chain through RPC. It does not copy simulator state. Expand an event to see the
            ciphertext handle, which is opaque encrypted data, not a balance.
          </p>
        </div>
      ) : null}
    </section>
  );
}
