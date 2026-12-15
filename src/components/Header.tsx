interface HeaderProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenSettings: () => void;
}

export default function Header({ theme, onToggleTheme, onOpenSettings }: HeaderProps) {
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
          title="Paramètres : racine de la bibliothèque UCS, format de sortie par défaut"
        >
          Paramètres
        </button>
        <button
          className="btn"
          onClick={onToggleTheme}
          title={theme === 'dark' ? 'Passer en mode clair' : 'Passer en mode sombre'}
        >
          {theme === 'dark' ? 'Clair' : 'Sombre'}
        </button>
      </div>
    </header>
  );
}
