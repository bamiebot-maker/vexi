import { useEffect, useState } from "react";
import { GuidedScenario } from "../components/GuidedScenario";
import { Observer } from "../components/Observer";
import { Simulator } from "../components/Simulator";
import { SiteHeader } from "../components/SiteHeader";
import {
  api,
  describeApiError,
  type HealthResponse,
  type MetricsResponse,
  type ReadyResponse,
} from "../lib/api";
import { chainConfig } from "../lib/config";
import { shortenHex } from "../lib/format";

interface BackendStatus {
  state: "loading" | "online" | "not-ready" | "offline";
  message: string;
  health: HealthResponse | null;
  ready: ReadyResponse | null;
  metrics: MetricsResponse | null;
  metricsError: string | null;
}

const initialStatus: BackendStatus = {
  state: "loading",
  message: "Checking backend…",
  health: null,
  ready: null,
  metrics: null,
  metricsError: null,
};

function BackendStatusBar() {
  const [status, setStatus] = useState<BackendStatus>(initialStatus);

  useEffect(() => {
    let stopped = false;

    const poll = async () => {
      try {
        const health = await api.health();
        if (stopped) return;
        const ready = await api.ready();
        if (stopped) return;

        let metrics: MetricsResponse | null = null;
        let metricsError: string | null = null;
        try {
          metrics = await api.metrics();
        } catch (err) {
          metricsError = describeApiError(err);
        }
        if (stopped) return;

        if (!ready.ok) {
          setStatus({
            state: "not-ready",
            message:
              ready.reason === "shutting_down"
                ? "Backend online · shutting down (503)"
                : ready.db === "down"
                  ? "Backend online · database down (503)"
                  : "Backend online · not ready (503)",
            health,
            ready,
            metrics,
            metricsError,
          });
        } else {
          setStatus({
            state: "online",
            message: "Backend connected",
            health,
            ready,
            metrics,
            metricsError,
          });
        }
      } catch (err) {
        if (stopped) return;
        setStatus({
          state: "offline",
          message: describeApiError(err),
          health: null,
          ready: null,
          metrics: null,
          metricsError: null,
        });
      }
    };

    void poll();
    const timer = window.setInterval(() => void poll(), 8000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, []);

  const queue = status.ready?.queue ?? null;

  return (
    <div className="demo-statusbar" role="status" aria-live="polite">
      <div className="container demo-statusbar-inner">
        <span className={`api-chip api-${status.state}`}>
          <i aria-hidden="true" />
          {status.message}
        </span>
        {status.state === "online" && queue ? (
          <span className="statusbar-data mono">
            queue {queue.pending} pending · {queue.submitted} submitted · {queue.confirmed} confirmed · {queue.failed}{" "}
            failed
          </span>
        ) : null}
        {status.state === "online" && status.metrics ? (
          <span className="statusbar-data mono">
            API hits USSD {status.metrics.requests.ussd ?? 0} · SMS {status.metrics.requests.sms ?? 0} · tx confirmed{" "}
            {status.metrics.tx.confirmed}
          </span>
        ) : null}
        {status.state === "online" && status.metricsError ? (
          <span className="statusbar-data statusbar-warn mono" title={status.metricsError}>
            telemetry unavailable
          </span>
        ) : null}
        <span className="statusbar-data statusbar-mode mono">chain: {chainConfig.label}</span>
        {chainConfig.vaultAddress ? (
          chainConfig.explorerBase ? (
            <a
              className="statusbar-data mono"
              href={`${chainConfig.explorerBase}/address/${chainConfig.vaultAddress}`}
              target="_blank"
              rel="noreferrer"
            >
              vault: {shortenHex(chainConfig.vaultAddress, 8, 6)} ↗
            </a>
          ) : (
            <span className="statusbar-data mono" title={chainConfig.vaultAddress}>
              vault: {shortenHex(chainConfig.vaultAddress, 8, 6)}
            </span>
          )
        ) : (
          <span className="statusbar-data statusbar-warn mono">vault: not deployed yet</span>
        )}
      </div>
    </div>
  );
}

export function DemoPage() {
  return (
    <div className="page page-demo">
      <a className="skip-link" href="#demo-main">
        Skip to demo
      </a>
      <SiteHeader current="demo" />
      <BackendStatusBar />

      <main id="demo-main" className="demo-main">
        <div className="container">
          <div className="demo-intro">
            <span className="section-index mono">LIVE DEMO / DUAL PANE</span>
            <h1>
              Two views. <span className="soft">One truth.</span>
            </h1>
            <p>
              Left: a feature phone using the real VEXI backend. Right: the chain, read independently from RPC. The
              observer never copies simulator state.
            </p>
          </div>

          <GuidedScenario />

          <div className="demo-grid">
            <section className="sim-pane" aria-labelledby="sim-title">
              <div className="pane-heading">
                <span className="pane-index mono">01</span>
                <div className="pane-heading-text">
                  <h2 id="sim-title">Feature Phone Simulator</h2>
                  <p>USSD and plain SMS through the real backend.</p>
                </div>
              </div>
              <Simulator />
            </section>

            <Observer />
          </div>

          <div className="demo-notes">
            <div>
              <span className="field-label mono">HONEST STATES</span>
              <p>
                Every screen value comes from the backend or chain RPC. When a source is down or not configured, the
                interface says so. No balance, event, or receipt is invented.
              </p>
            </div>
            <div>
              <span className="field-label mono">ASYNC SETTLEMENT</span>
              <p>
                USSD transfers are queued and confirmed in the background. Final SMS confirmations go out through
                Africa&rsquo;s Talking. This local setup has no SMS provider, so read the on-chain result in the
                observer.
              </p>
            </div>
            <div>
              <span className="field-label mono">PRIVACY</span>
              <p>
                PINs, phone numbers, and amounts are never written to browser storage or logged to the console. PIN
                input is masked and cleared as soon as it is submitted.
              </p>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
