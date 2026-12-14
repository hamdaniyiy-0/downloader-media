export type ThemeMode = 'light' | 'dark';

interface TopBarProps {
  historyCount: number;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onClearHistory: () => void;
  canInstall?: boolean;
  onInstall?: () => void;
}

const NAV_ITEMS = [
  { href: '#pengunduh', label: 'Pengunduh' },
  { href: '#platform', label: 'Platform' },
  { href: '#riwayat', label: 'Riwayat' },
  { href: '#panduan', label: 'Panduan' },
];

export function TopBar({
  historyCount,
  theme,
  onToggleTheme,
  onClearHistory,
  canInstall = false,
  onInstall,
}: TopBarProps) {
  const isDark = theme === 'dark';

  return (
    <header className="sticky top-0 z-40 border-b border-[var(--border)] bg-[var(--surface)] transition-colors">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 md:px-6">
        <a
          href="#pengunduh"
          className="whitespace-nowrap text-[15px] font-bold tracking-[-0.02em] text-[var(--text-primary)]"
        >
          MediaVault <span className="font-semibold text-[var(--text-secondary)]">Studio</span>
        </a>

        <nav aria-label="Navigasi utama" className="hidden items-center gap-6 lg:flex">
          {NAV_ITEMS.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className="nav-link text-sm font-medium text-[var(--text-secondary)]"
            >
              {item.label}
            </a>
          ))}
        </nav>

        <div className="flex items-center gap-2">
          {canInstall && onInstall ? (
            <button
              type="button"
              onClick={onInstall}
              className="btn-primary hidden h-9 px-3 text-xs sm:inline-flex"
            >
              Install App
            </button>
          ) : null}
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={isDark ? 'Aktifkan Mode Light' : 'Aktifkan Mode Night'}
            aria-pressed={isDark}
            title={isDark ? 'Beralih ke Mode Light' : 'Beralih ke Mode Night'}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] sm:px-3"
          >
            {isDark ? (
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-4 w-4 text-amber-400"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2" />
                <path d="M12 20v2" />
                <path d="m4.93 4.93 1.41 1.41" />
                <path d="m17.66 17.66 1.41 1.41" />
                <path d="M2 12h2" />
                <path d="M20 12h2" />
                <path d="m6.34 17.66-1.41 1.41" />
                <path d="m19.07 4.93-1.41 1.41" />
              </svg>
            ) : (
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-4 w-4 text-slate-700"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
              </svg>
            )}
            <span className="hidden sm:inline">{isDark ? 'Light' : 'Night'}</span>
          </button>

          <button
            type="button"
            onClick={onClearHistory}
            disabled={historyCount === 0}
            className="clear-history-button text-sm font-medium"
          >
            Bersihkan Riwayat
          </button>
        </div>
      </div>

      <nav
        aria-label="Navigasi seluler"
        className="flex items-center gap-6 overflow-x-auto border-t border-[var(--border)] px-4 py-2.5 lg:hidden"
      >
        {NAV_ITEMS.map((item) => (
          <a
            key={item.href}
            href={item.href}
            className="nav-link whitespace-nowrap text-sm font-medium text-[var(--text-secondary)]"
          >
            {item.label}
          </a>
        ))}
      </nav>
    </header>
  );
}
