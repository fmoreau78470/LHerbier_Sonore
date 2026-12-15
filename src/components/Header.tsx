interface HeaderProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenSettings: () => void;
}

export default function Header({ theme, onToggleTheme, onOpenSettings }: HeaderProps) {
  const isDark = theme === 'dark';
  return (
    <header
      className="flex items-center justify-between px-5 py-3 border-b"
      style={{ borderColor: 'var(--border)', background: 'var(--bg-elev)' }}
    >
      <div className="flex items-center gap-3">
        <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
          <path
            d="M13 22c0-7 2-12 9-16-1 9-3 14-9 16Z"
            fill="var(--accent)"
            opacity="0.85"
          />
          <path
            d="M13 22C10 16 7 13 3 12c2 7 5 9 10 10Z"
            fill="var(--accent)"
            opacity="0.55"
          />
          <path d="M13 22v2" stroke="var(--accent-strong)" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        <div>
          <h1 className="text-base font-semibold leading-tight">L&rsquo;Herbier sonore</h1>
          <p className="text-xs" style={{ color: 'var(--text-faint)' }}>
            Écouter, découper, cataloguer — atelier d&rsquo;écoute non destructif
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <button
          className="btn"
          onClick={onOpenSettings}
          title="Réglages"
          aria-label="Réglages"
          style={{ display: 'flex', alignItems: 'center', padding: '6px 8px' }}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="3.2" stroke="var(--text)" strokeWidth="1.7" />
            <path
              d="M12 2.8v2.6M12 18.6v2.6M4.9 4.9l1.9 1.9M17.2 17.2l1.9 1.9M2.8 12h2.6M18.6 12h2.6M4.9 19.1l1.9-1.9M17.2 6.8l1.9-1.9"
              stroke="var(--text)"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
          </svg>
        </button>
        <button
          className="btn"
          onClick={onToggleTheme}
          title={isDark ? 'Passer en mode clair' : 'Passer en mode sombre'}
          aria-label={isDark ? 'Passer en mode clair' : 'Passer en mode sombre'}
          style={{ display: 'flex', alignItems: 'center', padding: '6px 8px' }}
        >
        {isDark ? (
          // Soleil : proposer le mode clair
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="4.2" stroke="var(--text)" strokeWidth="1.7" />
            <g stroke="var(--text)" strokeWidth="1.7" strokeLinecap="round">
              <path d="M12 2.5v2.4" />
              <path d="M12 19.1v2.4" />
              <path d="M2.5 12h2.4" />
              <path d="M19.1 12h2.4" />
              <path d="M5.2 5.2l1.7 1.7" />
              <path d="M17.1 17.1l1.7 1.7" />
              <path d="M18.8 5.2l-1.7 1.7" />
              <path d="M6.9 17.1l-1.7 1.7" />
            </g>
          </svg>
        ) : (
          // Lune : proposer le mode sombre
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M20 13.5A8.1 8.1 0 0 1 10.5 4a8.2 8.2 0 1 0 9.5 9.5Z"
              stroke="var(--text)"
              strokeWidth="1.7"
              strokeLinejoin="round"
            />
          </svg>
        )}
        </button>
      </div>
    </header>
  );
}
