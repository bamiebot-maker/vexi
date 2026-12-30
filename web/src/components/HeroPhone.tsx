import { useCallback, useEffect, useRef, useState } from "react";
import { Phone } from "./Phone";
import { SERVICE_CODE } from "../lib/ussd";
import { usePrefersReducedMotion } from "../lib/hooks";

const MENU_LINES = [
  "Vexi Confidential cUSDT",
  "1. Send cUSDT",
  "2. Check Balance",
  "3. Set Daily Cap",
  "4. Lock / Unlock Vault",
  "00. Cancel",
];

const KEY_STEP_MS = 310;
const FIRST_KEY_MS = 520;
const KEY_DOWN_MS = 140;
const MENU_DELAY_MS = 420;

export function HeroPhone() {
  const reducedMotion = usePrefersReducedMotion();
  const [typed, setTyped] = useState("");
  const [phase, setPhase] = useState<"typing" | "menu">("typing");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const timers = useRef<number[]>([]);

  const clearTimers = useCallback(() => {
    timers.current.forEach((id) => window.clearTimeout(id));
    timers.current = [];
  }, []);

  const run = useCallback(() => {
    clearTimers();
    setActiveKey(null);

    if (reducedMotion) {
      setTyped(SERVICE_CODE);
      setPhase("menu");
      return;
    }

    setTyped("");
    setPhase("typing");
    const chars = SERVICE_CODE.split("");

    chars.forEach((ch, index) => {
      timers.current.push(
        window.setTimeout(() => {
          setTyped(SERVICE_CODE.slice(0, index + 1));
          setActiveKey(ch);
          timers.current.push(window.setTimeout(() => setActiveKey(null), KEY_DOWN_MS));
        }, FIRST_KEY_MS + index * KEY_STEP_MS)
      );
    });

    timers.current.push(
      window.setTimeout(() => setPhase("menu"), FIRST_KEY_MS + chars.length * KEY_STEP_MS + MENU_DELAY_MS)
    );
  }, [clearTimers, reducedMotion]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    if (reducedMotion) {
      run();
      return () => clearTimers();
    }

    let observer: IntersectionObserver | null = null;
    if ("IntersectionObserver" in window) {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            setStarted(true);
            observer?.disconnect();
          }
        },
        { threshold: 0.35 }
      );
      observer.observe(stage);
    } else {
      setStarted(true);
    }

    return () => {
      observer?.disconnect();
      clearTimers();
    };
  }, [clearTimers, reducedMotion, run]);

  useEffect(() => {
    if (!started) return;
    run();
  }, [started, run]);

  const handleReplay = () => {
    setStarted(true);
    run();
  };

  return (
    <div className="hero-phone-stage" ref={stageRef}>
      <div className="hero-phone-glow" aria-hidden="true" />
      <Phone tilt activeKey={activeKey} label="Illustrative VEXI feature phone showing USSD code entry">
        {phase === "typing" ? (
          <div className="scr scr-dialer">
            <span className="scr-kicker">USSD</span>
            <span className="scr-dial-label">Enter code</span>
            <span className="scr-dial-code">
              {typed}
              <span className="scr-cursor" aria-hidden="true">
                ▌
              </span>
            </span>
            <span className="scr-dial-hint">{typed.length === 0 ? SERVICE_CODE : "Press the hash key to dial"}</span>
          </div>
        ) : (
          <div className="scr scr-ussd">
            <span className="scr-ussd-title">{MENU_LINES[0]}</span>
            <ul className="scr-ussd-menu">
              {MENU_LINES.slice(1).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        )}
      </Phone>

      <div className="hero-phone-caption">
        <span className="mono">Illustrative USSD preview. No transaction is sent.</span>
        <button type="button" className="text-button" onClick={handleReplay}>
          Replay USSD entry
        </button>
      </div>
    </div>
  );
}
