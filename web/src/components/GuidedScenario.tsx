import { useState } from "react";
import { api, describeApiError } from "../lib/api";
import { promptsForPin } from "../lib/ussd";

const ADA_PHONE = "+2348011112222";
const ADA_PIN = "4821";
const TARGET = "Mama";
const DAILY_CAP = "50";
const OVER_CAP_AMOUNT = "60";
const AFTER_LOCK_AMOUNT = "5";

type ScenarioPersona = "ada" | "attacker";
type StepId = "cap" | "overcap" | "balance" | "lock" | "blocked";
type StepStatus = "idle" | "running" | "done" | "error";

interface StepState {
  status: StepStatus;
  replies: string[];
  summary: string | null;
  error: string | null;
}

interface GuidedSmsEventDetail {
  personaId: ScenarioPersona;
  outgoing: string;
  reply: string;
  masked: boolean;
}

const initialSteps: Record<StepId, StepState> = {
  cap: { status: "idle", replies: [], summary: null, error: null },
  overcap: { status: "idle", replies: [], summary: null, error: null },
  balance: { status: "idle", replies: [], summary: null, error: null },
  lock: { status: "idle", replies: [], summary: null, error: null },
  blocked: { status: "idle", replies: [], summary: null, error: null },
};

const STEP_ORDER: StepId[] = ["cap", "overcap", "balance", "lock", "blocked"];

const STEP_COPY: Record<StepId, { title: string; detail: string; action: string }> = {
  cap: {
    title: "Ada sets an encrypted daily cap",
    detail: `Sends CAP ${DAILY_CAP} by SMS, confirms with her PIN, then reads her starting balance from the backend.`,
    action: "Set cap 50",
  },
  overcap: {
    title: "SIM-Swapper tries to send over the cap",
    detail: `Uses Ada's number and seeded PIN (SIM and PIN compromised in this controlled demo) to send ${OVER_CAP_AMOUNT} cUSDT to ${TARGET}.`,
    action: `Attempt ${OVER_CAP_AMOUNT} cUSDT`,
  },
  balance: {
    title: "Ada checks her balance",
    detail: "Reads her decrypted balance again from the backend and compares it with the starting balance.",
    action: "Check balance",
  },
  lock: {
    title: "Ada locks the vault",
    detail: "Sends LOCK by SMS and confirms with her PIN.",
    action: "Lock vault",
  },
  blocked: {
    title: "SIM-Swapper tries another transfer",
    detail: `Attempts ${AFTER_LOCK_AMOUNT} cUSDT with the same compromised SIM and PIN. The backend should reject it because the vault is locked.`,
    action: `Attempt ${AFTER_LOCK_AMOUNT} cUSDT`,
  },
};

function emitToSimulator(detail: GuidedSmsEventDetail) {
  window.dispatchEvent(new CustomEvent<GuidedSmsEventDetail>("vexi:simulator-sms", { detail }));
}

async function sendSmsCommand(from: string, text: string): Promise<string> {
  const res = await api.sms({ id: crypto.randomUUID(), from, text });
  return res.reply;
}

async function runSmsStep(
  personaId: ScenarioPersona,
  phone: string,
  command: string
): Promise<{ replies: string[]; finalReply: string }> {
  const replies: string[] = [];
  const first = await sendSmsCommand(phone, command);
  replies.push(first);
  emitToSimulator({ personaId, outgoing: command, reply: first, masked: false });

  if (!promptsForPin(first)) {
    return { replies, finalReply: first };
  }

  const second = await sendSmsCommand(phone, ADA_PIN);
  replies.push(second);
  emitToSimulator({ personaId, outgoing: ADA_PIN, reply: second, masked: true });
  return { replies, finalReply: second };
}

function parseBalance(reply: string): string | null {
  const match = reply.match(/Balance:\s*([0-9][0-9,]*\.?[0-9]*)\s*cUSDT/i);
  return match ? match[1].replace(/,/g, "") : null;
}

function toNumber(value: string): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function GuidedScenario() {
  const [steps, setSteps] = useState<Record<StepId, StepState>>(initialSteps);
  const [baselineBalance, setBaselineBalance] = useState<string | null>(null);
  const [running, setRunning] = useState<StepId | null>(null);
  const [hasRun, setHasRun] = useState(false);

  const updateStep = (id: StepId, next: StepState) => {
    setSteps((prev) => ({ ...prev, [id]: next }));
  };

  const runStep = async (id: StepId) => {
    if (running) return;
    setRunning(id);
    setHasRun(true);
    updateStep(id, { status: "running", replies: [], summary: null, error: null });

    try {
      if (id === "cap") {
        const cap = await runSmsStep("ada", ADA_PHONE, `CAP ${DAILY_CAP}`);
        if (!/Daily cap set/i.test(cap.finalReply)) {
          throw new Error(cap.finalReply);
        }
        const balance = await runSmsStep("ada", ADA_PHONE, "BALANCE");
        const baseline = parseBalance(balance.finalReply);
        if (!baseline) {
          throw new Error(balance.finalReply);
        }
        setBaselineBalance(baseline);
        updateStep("cap", {
          status: "done",
          replies: [...cap.replies, ...balance.replies],
          summary: `Daily cap set to ${DAILY_CAP}.00 cUSDT. Starting balance: ${baseline} cUSDT.`,
          error: null,
        });
        return;
      }

      if (id === "overcap") {
        const result = await runSmsStep("attacker", ADA_PHONE, `SEND ${OVER_CAP_AMOUNT} TO ${TARGET.toUpperCase()}`);
        if (!/^Sent /i.test(result.finalReply)) {
          throw new Error(result.finalReply);
        }
        updateStep("overcap", {
          status: "done",
          replies: result.replies,
          summary:
            "Backend accepted the transfer request. Check the Public Observer for the real transaction receipt and event data.",
          error: null,
        });
        return;
      }

      if (id === "balance") {
        const result = await runSmsStep("ada", ADA_PHONE, "BALANCE");
        const current = parseBalance(result.finalReply);
        if (!current) {
          throw new Error(result.finalReply);
        }
        const before = baselineBalance !== null ? toNumber(baselineBalance) : null;
        const after = toNumber(current);
        let summary = `Current balance: ${current} cUSDT. Starting balance: ${baselineBalance ?? "unknown"} cUSDT.`;
        if (before !== null && after !== null) {
          if (before === after) {
            summary = `Balance unchanged at ${current} cUSDT. 0 cUSDT moved.`;
          } else {
            const moved = Math.abs(before - after);
            summary = `Balance changed from ${baselineBalance} to ${current} cUSDT (${moved} cUSDT difference).`;
          }
        }
        updateStep("balance", {
          status: "done",
          replies: result.replies,
          summary,
          error: null,
        });
        return;
      }

      if (id === "lock") {
        const result = await runSmsStep("ada", ADA_PHONE, "LOCK");
        if (!/Vault locked/i.test(result.finalReply)) {
          throw new Error(result.finalReply);
        }
        updateStep("lock", {
          status: "done",
          replies: result.replies,
          summary: result.finalReply,
          error: null,
        });
        return;
      }

      const result = await runSmsStep(
        "attacker",
        ADA_PHONE,
        `SEND ${AFTER_LOCK_AMOUNT} TO ${TARGET.toUpperCase()}`
      );
      if (!/Your vault is locked/i.test(result.finalReply)) {
        throw new Error(result.finalReply);
      }
      updateStep("blocked", {
        status: "done",
        replies: result.replies,
        summary: `Backend rejection: ${result.finalReply}`,
        error: null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : describeApiError(err);
      updateStep(id, {
        status: "error",
        replies: [message],
        summary: null,
        error: message,
      });
    } finally {
      setRunning(null);
    }
  };

  const resetScenario = () => {
    if (running) return;
    setSteps(initialSteps);
    setBaselineBalance(null);
    setHasRun(false);
  };

  const observerLink = (
    <button
      type="button"
      className="text-button guided-observer-link"
      onClick={() => document.getElementById("observer-title")?.scrollIntoView({ block: "start" })}
    >
      Jump to Public Observer
    </button>
  );

  return (
    <section className="guided" aria-labelledby="guided-title" data-testid="guided-scenario">
      <div className="guided-head">
        <span className="section-index mono">GUIDED SCENARIO / SIM-SWAP CONTAINMENT</span>
        <h2 id="guided-title">Cap the loss. Prove the execution. Lock the vault.</h2>
        <p className="guided-intro">
          Five steps drive the real local backend. The Public Observer reads chain RPC independently and shows the
          actual receipt status and events.
        </p>
        <p className="guided-assumption">
          <strong>Controlled assumption:</strong> both the SIM and Ada&rsquo;s PIN are compromised in this demo. The
          scenario uses Ada&rsquo;s seeded PIN for the SIM-Swapper. SIM possession alone does not bypass PIN
          verification.
        </p>
        <div className="guided-head-actions">
          {hasRun ? (
            <button type="button" className="text-button" onClick={resetScenario} disabled={running !== null}>
              Start over
            </button>
          ) : null}
          {observerLink}
        </div>
        {hasRun ? (
          <p className="guided-reset-note">
            Starting over clears only this panel. Backend and chain state stay as they are. Restart the local harness
            to return to the seeded state.
          </p>
        ) : null}
      </div>

      <ol className="guided-steps">
        {STEP_ORDER.map((id, index) => {
          const step = steps[id];
          const priorDone =
            index === 0 || steps[STEP_ORDER[index - 1]].status === "done";
          const canRun = priorDone && running === null && step.status !== "running";
          const copy = STEP_COPY[id];

          return (
            <li
              key={id}
              className={`guided-step guided-step-${step.status}`}
              data-testid={`guided-step-${id}`}
              data-status={step.status}
            >
              <div className="guided-step-top">
                <span className="guided-step-index mono">{String(index + 1).padStart(2, "0")}</span>
                <div className="guided-step-text">
                  <h3>{copy.title}</h3>
                  <p>{copy.detail}</p>
                </div>
                <button
                  type="button"
                  className="button button-outline button-small guided-run"
                  onClick={() => void runStep(id)}
                  disabled={!canRun}
                  data-testid={`guided-run-${id}`}
                >
                  {step.status === "running" ? "Running…" : step.status === "done" ? "Run again" : copy.action}
                </button>
              </div>

              {step.replies.length > 0 ? (
                <div className="guided-result" role="status" aria-live="polite">
                  <span className="field-label mono">Actual backend replies</span>
                  <ul className="guided-replies">
                    {step.replies.map((reply, replyIndex) => (
                      <li key={`${id}-reply-${replyIndex}`} className="mono">
                        {reply}
                      </li>
                    ))}
                  </ul>
                  {step.summary ? <p className="guided-summary">{step.summary}</p> : null}
                  {step.error ? (
                    <p className="guided-error" role="alert">
                      {step.error}
                    </p>
                  ) : null}
                  {id === "overcap" && step.status === "done" ? (
                    <p className="guided-hint">
                      A successful receipt only means the transaction executed. It does not prove that funds moved. Use
                      the observer and Ada&rsquo;s balance check to verify movement.
                    </p>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
