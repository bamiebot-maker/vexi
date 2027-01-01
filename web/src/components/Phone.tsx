import { useEffect, useRef, useState, type ReactNode } from "react";

interface KeyDef {
  id: string;
  label: ReactNode;
  aria: string;
  className?: string;
}

const letterKeys = (letters: string): KeyDef[] =>
  letters.split("").map((ch) => ({ id: ch, label: ch, aria: `Key ${ch}` }));

const KEY_ROWS: KeyDef[][] = [
  "1234567890".split("").map((ch) => ({ id: ch, label: ch, aria: `Key ${ch}` })),
  letterKeys("QWERTYUIOP"),
  [...letterKeys("ASDFGHJKL"), { id: "backspace", label: "⌫", aria: "Backspace", className: "key-tool" }],
  [
    { id: "*", label: "*", aria: "Star key", className: "key-symbol" },
    ...letterKeys("ZXCVBNM"),
    { id: "#", label: "#", aria: "Hash key", className: "key-symbol" },
  ],
  [
    { id: "space", label: "space", aria: "Space", className: "key-space" },
    { id: ".", label: ".", aria: "Period" },
    { id: "enter", label: "↵", aria: "Enter", className: "key-tool" },
  ],
];

interface PhoneProps {
  children: ReactNode;
  onKeyPress?: (id: string) => void;
  activeKey?: string | null;
  tilt?: boolean;
  className?: string;
  label?: string;
}

export function Phone({ children, onKeyPress, activeKey, tilt = false, className = "", label }: PhoneProps) {
  const [pressed, setPressed] = useState<string | null>(null);
  const pressTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    };
  }, []);

  const handlePress = (id: string) => {
    setPressed(id);
    if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    pressTimer.current = window.setTimeout(() => setPressed(null), 150);
    onKeyPress?.(id);
  };

  const isPressed = (id: string) => activeKey === id || pressed === id;

  return (
    <div className={`phone-wrap ${tilt ? "phone-tilt" : ""} ${className}`} role="group" aria-label={label ?? "VEXI feature phone"}>
      <span className="phone-side phone-side-left" aria-hidden="true" />
      <span className="phone-side phone-side-right" aria-hidden="true" />

      <div className="phone-body">
        <div className="phone-top" aria-hidden="true">
          <span className="phone-led" />
          <span className="phone-speaker" />
        </div>

        <div className="phone-screen-frame">
          <div className="phone-screen">
            <div className="phone-statusbar" aria-hidden="true">
              <span className="statusbar-brand">VEXI</span>
              <span className="statusbar-right">
                <span className="signal-bars">
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
                <span className="battery">
                  <i />
                </span>
              </span>
            </div>
            <div className="phone-content" aria-live="polite">
              {children}
            </div>
          </div>
        </div>

        <div className="phone-nav">
          <button
            type="button"
            className={`phone-navkey navkey-call ${isPressed("call") ? "is-pressed" : ""}`}
            aria-label="Call — dial or send"
            onClick={() => handlePress("call")}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M6.6 3.8c.5-.4 1.2-.3 1.6.1l2.2 2.6c.4.5.4 1.2 0 1.7L9 9.8c.9 2 2.4 3.5 4.4 4.4l1.6-1.4c.5-.4 1.2-.4 1.7 0l2.6 2.2c.4.4.5 1.1.1 1.6l-1.2 1.5c-.5.6-1.3.9-2.1.8C10.4 18.1 5.9 13.6 4.3 7.9c-.2-.8.1-1.6.7-2.1l1.6-2Z"
                fill="currentColor"
              />
            </svg>
          </button>

          <button
            type="button"
            className={`phone-trackpad ${isPressed("enter") ? "is-pressed" : ""}`}
            aria-label="Trackpad — select or send"
            onClick={() => handlePress("enter")}
          >
            <span aria-hidden="true" />
          </button>

          <button
            type="button"
            className={`phone-navkey navkey-end ${isPressed("end") ? "is-pressed" : ""}`}
            aria-label="End — cancel or clear"
            onClick={() => handlePress("end")}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7 14.5c2.9-1.2 7.1-1.2 10 0l1.6 1.2-2 3-2.2-1.4a7.6 7.6 0 0 0-4.8 0L7.4 18.7l-2-3L7 14.5Z" fill="currentColor" />
              <rect x="8" y="3.5" width="8" height="2" rx="1" fill="currentColor" />
            </svg>
          </button>
        </div>

        <div className="phone-keyboard" role="group" aria-label="Phone keypad">
          {KEY_ROWS.map((row, rowIndex) => (
            <div className="key-row" key={rowIndex}>
              {row.map((key) => (
                <button
                  key={key.id}
                  type="button"
                  className={`phone-key ${key.className ?? ""} ${isPressed(key.id) ? "is-pressed" : ""}`}
                  aria-label={key.aria}
                  onClick={() => handlePress(key.id)}
                >
                  {key.label}
                </button>
              ))}
            </div>
          ))}
        </div>

        <div className="phone-chin" aria-hidden="true">
          VEXI
        </div>
      </div>
    </div>
  );
}
