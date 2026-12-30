export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <span className={`brand ${compact ? "brand-compact" : ""}`}>
      <svg className="brand-mark" viewBox="0 0 32 32" role="img" aria-label="VEXI mark">
        <rect width="32" height="32" rx="8" fill="#171717" />
        <path d="M8.5 9.5 16 23l7.5-13.5h-4.3L16 15.8l-3.2-6.3H8.5Z" fill="#F5F3EF" />
        <rect x="21.2" y="7" width="3.2" height="3.2" rx="0.8" fill="#F0B90B" />
      </svg>
      <span className="brand-word">VEXI</span>
    </span>
  );
}
