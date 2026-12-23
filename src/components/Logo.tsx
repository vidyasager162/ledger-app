/** Ledger rows climbing like steps, with a coin on top: entries adding up to net worth. Same drawing as public/logo.svg. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden>
      <defs>
        <linearGradient id="logo-gradient" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#4f46e5" />
          <stop offset="1" stopColor="#06a6b2" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8.5" fill="url(#logo-gradient)" />
      <rect x="5.7" y="22.2" width="20.6" height="4.4" rx="2.2" fill="#fff" />
      <rect x="12.6" y="14.7" width="13.7" height="4.4" rx="2.2" fill="#fff" fillOpacity=".88" />
      <circle cx="23.1" cy="8.5" r="3.2" fill="#ffd666" />
    </svg>
  );
}
