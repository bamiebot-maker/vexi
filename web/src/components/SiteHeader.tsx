import { useEffect, useState } from "react";
import { Logo } from "./Logo";

interface SiteHeaderProps {
  current: "landing" | "demo";
}

const SECTIONS = [
  { label: "How It Works", id: "how-it-works" },
  { label: "Privacy", id: "privacy" },
  { label: "Technology", id: "technology" },
];

export function SiteHeader({ current }: SiteHeaderProps) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const sectionHref = (id: string) => (current === "landing" ? `#${id}` : `/#${id}`);

  return (
    <header className="site-header">
      <div className="nav-shell">
        <a className="nav-brand" href="/" aria-label="VEXI home">
          <Logo />
        </a>

        <nav className="nav-links" aria-label="Primary">
          {SECTIONS.map((section) => (
            <a key={section.id} href={sectionHref(section.id)}>
              {section.label}
            </a>
          ))}
          <a href="/demo" className={current === "demo" ? "is-current" : ""} aria-current={current === "demo" ? "page" : undefined}>
            Demo
          </a>
        </nav>

        <div className="nav-actions">
          <a className="button button-dark button-small" href="/demo">
            Launch Demo
          </a>
          <button
            type="button"
            className="nav-toggle"
            aria-label={open ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={open}
            aria-controls="mobile-nav"
            onClick={() => setOpen((value) => !value)}
          >
            <span />
            <span />
          </button>
        </div>
      </div>

      {open ? (
        <nav id="mobile-nav" className="nav-mobile" aria-label="Mobile primary">
          {SECTIONS.map((section) => (
            <a key={section.id} href={sectionHref(section.id)} onClick={() => setOpen(false)}>
              {section.label}
            </a>
          ))}
          <a href="/demo" onClick={() => setOpen(false)}>
            Demo
          </a>
          <a className="nav-mobile-cta" href="/demo" onClick={() => setOpen(false)}>
            Launch Demo
          </a>
        </nav>
      ) : null}
    </header>
  );
}
