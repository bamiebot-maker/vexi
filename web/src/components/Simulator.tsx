import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { api, describeApiError } from "../lib/api";
import { formatClockTime } from "../lib/format";
import {
  SERVICE_CODE,
  isUsableDialCode,
  maskInput,
  nextUssdText,
  parseUssdReply,
  promptsForPin,
} from "../lib/ussd";
import { Phone } from "./Phone";

type PersonaId = "ada" | "mama" | "attacker";
type Tab = "ussd" | "sms";

interface Persona {
  id: PersonaId;
  name: string;
  role: string;
  phone: string;
  pinHint?: string;
  aliasHint?: string;
}

const PERSONAS: Persona[] = [
  {
    id: "ada",
    name: "Ada",
    role: "Sender · funded vault",
    phone: "+2348011112222",
    pinHint: "4821",
    aliasHint: "Mama → +2348033334444",
  },
  {
    id: "mama",
    name: "Mama",
    role: "Recipient",
    phone: "+2348033334444",
    pinHint: "9102",
  },
  {
    id: "attacker",
    name: "SIM-Swapper",
    role: "Hijacked Ada's SIM · no PIN (drain target +2348099998888)",
    phone: "+2348011112222",
    aliasHint: "attacker target → +2348099998888",
  },
];

interface SmsMessage {
  id: string;
  kind: "user" | "vexi" | "system";
  text: string;
  time: string;
}

interface GuidedSmsEventDetail {
  personaId: PersonaId;
  outgoing: string;
  reply: string;
  masked: boolean;
}

interface UssdState {
  stage: "idle" | "active" | "closed";
  dialed: string;
  input: string;
  text: string;
  lines: string[];
  received: string;
  loading: boolean;
  error: string | null;
}

const emptyUssd = (): UssdState => ({
  stage: "idle",
  dialed: "",
  input: "",
  text: "",
  lines: [],
  received: "",
  loading: false,
  error: null,
});

const SMS_CHIPS = ["BALANCE", "SEND 15 TO MAMA", "CAP 50", "LOCK", "UNLOCK"];

export function Simulator() {
  const [personaId, setPersonaId] = useState<PersonaId>("ada");
  const persona = PERSONAS.find((item) => item.id === personaId) ?? PERSONAS[0];
  const [tab, setTab] = useState<Tab>("ussd");
  const [ussd, setUssd] = useState<UssdState>(emptyUssd);
  const [smsInput, setSmsInput] = useState("");
  const [threads, setThreads] = useState<Record<string, SmsMessage[]>>({});
  const [pendingPin, setPendingPin] = useState<Record<string, boolean>>({});
  const [smsLoadingFor, setSmsLoadingFor] = useState<PersonaId | null>(null);

  const personaRef = useRef<PersonaId>("ada");
  const sessionIdRef = useRef<string | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);

  const messages = threads[personaId] ?? [];
  const smsLoading = smsLoadingFor === personaId;
  const awaitingPin = ussd.stage === "active" && promptsForPin(ussd.lines.join("\n"));
  const smsAwaitingPin = Boolean(pendingPin[personaId]);

  useEffect(() => {
    if (threadRef.current) {
      threadRef.current.scrollTop = threadRef.current.scrollHeight;
    }
  }, [messages.length, smsLoading, tab, personaId]);

  useEffect(() => {
    const onGuidedSms = (event: Event) => {
      const detail = (event as CustomEvent<GuidedSmsEventDetail>).detail;
      if (!detail || !PERSONAS.some((item) => item.id === detail.personaId)) return;
      const forPersona = detail.personaId;
      personaRef.current = forPersona;
      setPersonaId(forPersona);
      setTab("sms");
      sessionIdRef.current = null;
      setUssd(emptyUssd());
      setSmsInput("");
      const time = formatClockTime(Date.now());
      setThreads((prev) => ({
        ...prev,
        [forPersona]: [
          ...(prev[forPersona] ?? []),
          {
            id: crypto.randomUUID(),
            kind: "user",
            text: detail.masked ? maskInput(detail.outgoing) : detail.outgoing,
            time,
          },
          { id: crypto.randomUUID(), kind: "vexi", text: detail.reply, time },
        ],
      }));
    };
    window.addEventListener("vexi:simulator-sms", onGuidedSms);
    return () => window.removeEventListener("vexi:simulator-sms", onGuidedSms);
  }, []);

  const switchPersona = (id: PersonaId) => {
    if (id === personaId) return;
    personaRef.current = id;
    setPersonaId(id);
    sessionIdRef.current = null;
    setUssd(emptyUssd());
    setSmsInput("");
  };

  const sendUssd = async (nextText: string, mode: "dial" | "step" | "cancel", forPersona: Persona) => {
    const sessionId = sessionIdRef.current;
    if (!sessionId) return;
    setUssd((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const res = await api.ussd({
        sessionId,
        phoneNumber: forPersona.phone,
        text: nextText,
        serviceCode: SERVICE_CODE,
      });
      if (personaRef.current !== forPersona.id) return;
      const { ended, body } = parseUssdReply(res.reply);
      setUssd((prev) => ({
        ...prev,
        loading: false,
        error: null,
        text: nextText,
        lines: body.split("\n"),
        received: res.reply,
        stage: ended ? "closed" : "active",
        input: "",
      }));
      if (ended) sessionIdRef.current = null;
    } catch (err) {
      if (personaRef.current !== forPersona.id) return;
      const message = describeApiError(err);
      if (mode === "dial") sessionIdRef.current = null;
      setUssd((prev) => ({
        ...prev,
        loading: false,
        input: "",
        error: message,
        ...(mode === "dial" ? { stage: "idle" as const, lines: [] as string[], received: "" } : {}),
      }));
    }
  };

  const handleCall = () => {
    if (ussd.loading) return;
    if (ussd.stage === "active") {
      const value = ussd.input.trim();
      if (!value) return;
      const nextText = nextUssdText(ussd.text, value);
      setUssd((prev) => ({ ...prev, input: "" }));
      void sendUssd(nextText, "step", persona);
      return;
    }

    const code = ussd.stage === "closed" ? SERVICE_CODE : ussd.dialed;
    if (!isUsableDialCode(code)) {
      setUssd((prev) => ({
        ...prev,
        error: `Invalid USSD code. Dial ${SERVICE_CODE}.`,
      }));
      return;
    }
    sessionIdRef.current = crypto.randomUUID();
    setUssd({ ...emptyUssd(), stage: "active", loading: true, dialed: code });
    void sendUssd("", "dial", persona);
  };

  const handleEnd = () => {
    if (ussd.stage === "active") {
      if (ussd.loading) return;
      const nextText = nextUssdText(ussd.text, "00");
      setUssd((prev) => ({ ...prev, input: "" }));
      void sendUssd(nextText, "cancel", persona);
      return;
    }
    sessionIdRef.current = null;
    setUssd(emptyUssd());
  };

  const handleUssdKey = (id: string) => {
    if (id === "call" || id === "enter") {
      handleCall();
      return;
    }
    if (id === "end") {
      handleEnd();
      return;
    }
    if (ussd.loading) return;

    if (id === "backspace") {
      if (ussd.stage === "idle") {
        setUssd((prev) => ({ ...prev, dialed: prev.dialed.slice(0, -1), error: null }));
      } else if (ussd.stage === "active") {
        setUssd((prev) => ({ ...prev, input: prev.input.slice(0, -1), error: null }));
      }
      return;
    }

    const char = id === "space" ? " " : id === "." ? "." : id;

    if (ussd.stage === "idle" || ussd.stage === "closed") {
      if (!/^[0-9*#]$/.test(char)) return;
      if (ussd.stage === "closed") {
        setUssd({ ...emptyUssd(), dialed: char });
      } else {
        setUssd((prev) => ({ ...prev, dialed: prev.dialed + char, error: null }));
      }
      return;
    }

    if (awaitingPin && !/^\d$/.test(char)) return;
    const maxLength = awaitingPin ? 4 : 64;
    setUssd((prev) => {
      if (prev.input.length >= maxLength) return prev;
      return { ...prev, input: prev.input + char, error: null };
    });
  };

  const sendSms = async () => {
    if (smsLoading) return;
    const value = smsInput.trim();
    if (!value) return;

    const forPersona = persona;
    const isPin = smsAwaitingPin && /^\d{4}$/.test(value);
    const outgoing: SmsMessage = {
      id: crypto.randomUUID(),
      kind: "user",
      text: isPin ? maskInput(value) : value,
      time: formatClockTime(Date.now()),
    };

    setThreads((prev) => ({
      ...prev,
      [forPersona.id]: [...(prev[forPersona.id] ?? []), outgoing],
    }));
    setSmsInput("");
    setSmsLoadingFor(forPersona.id);

    try {
      const res = await api.sms({ id: crypto.randomUUID(), from: forPersona.phone, text: value });
      const reply: SmsMessage = {
        id: crypto.randomUUID(),
        kind: "vexi",
        text: res.reply,
        time: formatClockTime(Date.now()),
      };
      setThreads((prev) => ({
        ...prev,
        [forPersona.id]: [...(prev[forPersona.id] ?? []), reply],
      }));
      setPendingPin((prev) => ({
        ...prev,
        [forPersona.id]: promptsForPin(res.reply) || (isPin && /incorrect pin/i.test(res.reply)),
      }));
    } catch (err) {
      const failure: SmsMessage = {
        id: crypto.randomUUID(),
        kind: "system",
        text: describeApiError(err),
        time: formatClockTime(Date.now()),
      };
      setThreads((prev) => ({
        ...prev,
        [forPersona.id]: [...(prev[forPersona.id] ?? []), failure],
      }));
    } finally {
      setSmsLoadingFor((current) => (current === forPersona.id ? null : current));
    }
  };

  const handleSmsKey = (id: string) => {
    if (id === "enter" || id === "call") {
      void sendSms();
      return;
    }
    if (id === "end") {
      setSmsInput("");
      return;
    }
    if (id === "backspace") {
      setSmsInput((prev) => prev.slice(0, -1));
      return;
    }
    const char = id === "space" ? " " : id === "." ? "." : id;
    if (!/^[A-Za-z0-9*#. ]$/.test(char)) return;
    setSmsInput((prev) => (prev.length >= 300 ? prev : prev + char));
  };

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next: Tab = tab === "ussd" ? "sms" : "ussd";
    setTab(next);
    document.getElementById(next === "ussd" ? "sim-tab-ussd" : "sim-tab-sms")?.focus();
  };

  const handleKeyRef = useRef<(id: string) => void>(() => {});
  handleKeyRef.current = (id: string) => {
    if (tab === "ussd") handleUssdKey(id);
    else handleSmsKey(id);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) return;
        if (tag === "BUTTON" && (event.key === " " || event.key === "Enter")) return;
      }

      let id: string | null = null;
      if (event.key === "Backspace") id = "backspace";
      else if (event.key === "Enter") id = "enter";
      else if (event.key === " ") id = "space";
      else if (event.key.length === 1) {
        const upper = event.key.toUpperCase();
        if (/^[A-Z0-9*#.]$/.test(upper)) id = upper;
      }
      if (!id) return;
      event.preventDefault();
      handleKeyRef.current(id);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const showMaskedUssd = awaitingPin && ussd.input.length > 0;
  const queuedNotice =
    ussd.stage === "closed" && ussd.lines.some((line) => line.startsWith("Processing "));

  const ussdScreen =
    ussd.stage === "idle" && ussd.lines.length === 0 ? (
      <div className="scr scr-dialer">
        <span className="scr-kicker">USSD</span>
        <span className="scr-dial-label">Enter code</span>
        <span className="scr-dial-code">
          {ussd.dialed}
          <span className="scr-cursor" aria-hidden="true">
            ▌
          </span>
        </span>
        <span className="scr-dial-hint">{ussd.dialed ? "Press CALL to dial" : SERVICE_CODE}</span>
        {ussd.error ? (
          <div className="scr-error" role="alert">
            {ussd.error}
          </div>
        ) : null}
      </div>
    ) : (
      <div className="scr scr-ussd">
        <div className="scr-ussd-body">
          {ussd.lines.map((line, index) => (
            <div className={index === 0 ? "scr-line scr-line-title" : "scr-line"} key={`${index}-${line}`}>
              {line}
            </div>
          ))}
          {ussd.stage === "active" && !ussd.loading ? (
            <div className="scr-prompt">
              <span className="scr-prompt-arrow">›</span>
              <span>{showMaskedUssd ? maskInput(ussd.input) : ussd.input}</span>
              <span className="scr-cursor" aria-hidden="true">
                ▌
              </span>
            </div>
          ) : null}
          {ussd.loading ? <div className="scr-wait">Waiting for Vexi…</div> : null}
          {ussd.error ? (
            <div className="scr-error" role="alert">
              {ussd.error}
            </div>
          ) : null}
        </div>
        {ussd.stage === "closed" ? <div className="scr-note">Press any key to dial again.</div> : null}
      </div>
    );

  const smsScreen = (
    <div className="scr scr-sms">
      {messages.length === 0 && !smsLoading ? (
        <div className="scr-sms-empty">
          <span className="scr-sms-empty-title">Vexi SMS</span>
          <span>No messages yet.</span>
          <span>Try: BALANCE</span>
          <span>Or: SEND 15 TO MAMA</span>
        </div>
      ) : (
        <div className="scr-sms-thread" ref={threadRef}>
          {messages.map((message) => (
            <div key={message.id} className={`sms-bubble sms-${message.kind}`}>
              {message.text}
            </div>
          ))}
          {smsLoading ? <div className="sms-bubble sms-vexi sms-pending">…</div> : null}
        </div>
      )}
      <div className="scr-compose">
        <label className="scr-compose-label" htmlFor="sms-compose-input">
          SMS<span className="sr-only"> message</span>
        </label>
        <input
          id="sms-compose-input"
          className="scr-compose-input"
          type={smsAwaitingPin ? "password" : "text"}
          value={smsInput}
          placeholder="Type message"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          inputMode={smsAwaitingPin ? "numeric" : "text"}
          maxLength={smsAwaitingPin ? 4 : 300}
          disabled={smsLoading}
          onChange={(event) => {
            const value = smsAwaitingPin ? event.target.value.replace(/\D/g, "").slice(0, 4) : event.target.value.slice(0, 300);
            setSmsInput(value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void sendSms();
            }
          }}
        />
      </div>
    </div>
  );

  return (
    <div className="simulator">
      <div className="sim-top">
        <div className="sim-block">
          <span className="field-label">Test identity</span>
          <div className="persona-switch" role="group" aria-label="Test identity">
            {PERSONAS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`persona-button ${item.id === personaId ? "is-active" : ""}`}
                aria-pressed={item.id === personaId}
                onClick={() => switchPersona(item.id)}
              >
                {item.name}
              </button>
            ))}
          </div>
          <p className="persona-meta mono">
            {persona.phone}
            {persona.pinHint ? ` · PIN ${persona.pinHint}` : " · no PIN / no account"}
            {persona.aliasHint ? ` · alias ${persona.aliasHint}` : ""}
          </p>
          <p className="persona-role">{persona.role}</p>
        </div>

        <div className="sim-tabs" role="tablist" aria-label="Phone channel" onKeyDown={handleTabKeyDown}>
          <button
            type="button"
            role="tab"
            id="sim-tab-ussd"
            aria-controls="sim-phone-panel"
            aria-selected={tab === "ussd"}
            className={tab === "ussd" ? "is-active" : ""}
            onClick={() => setTab("ussd")}
          >
            USSD
          </button>
          <button
            type="button"
            role="tab"
            id="sim-tab-sms"
            aria-controls="sim-phone-panel"
            aria-selected={tab === "sms"}
            className={tab === "sms" ? "is-active" : ""}
            onClick={() => setTab("sms")}
          >
            Messages
          </button>
        </div>
      </div>

      <div
        className="sim-phone-area"
        id="sim-phone-panel"
        role="tabpanel"
        aria-labelledby={tab === "ussd" ? "sim-tab-ussd" : "sim-tab-sms"}
      >
        <Phone onKeyPress={(id) => handleKeyRef.current(id)} label={`${persona.name} feature phone simulator`}>
          {tab === "ussd" ? ussdScreen : smsScreen}
        </Phone>
      </div>

      <div className="sim-help">
        {tab === "ussd" ? (
          <>
            <p>
              Dial <code>{SERVICE_CODE}</code>, then press the call key. Type a menu option and press call to send it.{" "}
              <code>0</code> goes back. <code>00</code> cancels. The end key also cancels.
            </p>
            <p className="sim-help-muted">
              The screen shows the real backend reply. Loading and error states are live requests, not scripted
              animations.
            </p>
          </>
        ) : (
          <>
            <p id="sms-compose-hint">
              Type a plain SMS command in the message field or with the keypad, then press enter or call. Reply to the
              PIN challenge with your 4-digit PIN. PIN digits are masked on screen.
            </p>
            <div className="chip-row" aria-label="Example SMS commands">
              {SMS_CHIPS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  className="chip"
                  onClick={() => setSmsInput(chip)}
                  disabled={smsLoading}
                >
                  {chip}
                </button>
              ))}
            </div>
            <p className="sim-help-muted">Example commands only. Each chip fills the message box; it does not send.</p>
          </>
        )}

        {queuedNotice ? (
          <p className="sim-note" role="status">
            Transfer or account update accepted for background settlement. The backend sends the final confirmation by
            outbound SMS, which this dev setup does not expose. Watch the Public Observer for the on-chain result.
          </p>
        ) : null}
      </div>
    </div>
  );
}
