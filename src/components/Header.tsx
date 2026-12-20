import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';

import { RELEASES_URL, checkForUpdate, type UpdateInfo } from '../utils/updates';

interface HeaderProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onOpenHelp: () => void;
}

export default function Header({ theme, onToggleTheme, onOpenSettings, onOpenHelp }: HeaderProps) {
  const isDark = theme === 'dark';
  // Version lue de tauri.conf.json (API Tauri) ; vide tant que non chargée.
  const [version, setVersion] = useState('');
  // Mise à jour disponible (vérification GitHub au démarrage, au plus une
  // fois par 24 h), sinon null.
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  // Vérification à la demande (clic sur le badge de version) : force le
  // contrôle hors throttle de 24 h et donne un retour immédiat.
  const [checkState, setCheckState] = useState<'checking' | 'upToDate' | 'error' | null>(null);
  useEffect(() => {
    getVersion()
      .then((v) => {
        setVersion(v);
        return checkForUpdate(v);
      })
      .then((info) => setUpdate(info))
      .catch(() => {});
  }, []);
  const checkNow = useCallback(() => {
    if (!version || checkState === 'checking') return;
    setCheckState('checking');
    checkForUpdate(version, true)
      .then((info) => {
        setUpdate(info);
        setCheckState(info ? null : 'upToDate');
      })
      .catch(() => setCheckState('error'));
  }, [version, checkState]);
  // Les retours « À jour » / « Vérification impossible » sont transitoires.
  useEffect(() => {
    if (checkState !== 'upToDate' && checkState !== 'error') return;
    const timer = setTimeout(() => setCheckState(null), 5000);
    return () => clearTimeout(timer);
  }, [checkState]);
  return (
    <header
      className="flex items-center justify-between px-5 py-3 border-b"
      style={{ borderColor: 'var(--border)', background: 'var(--bg-elev)' }}
    >
      <div className="flex items-center gap-3">
        <img
          src={`${import.meta.env.BASE_URL}${isDark ? 'logo-sombre.png' : 'logo-clair.png'}`}
          width="30"
          height="30"
          alt=""
          className="rounded-md"
        />
        <div>
          <h1 className="text-base font-semibold leading-tight">
            L&rsquo;Herbier sonore
            {version && (
              <button
                onClick={checkNow}
                className="ml-2 text-[10px] font-normal tabular-nums px-1.5 py-0.5 rounded"
                style={{
                  color: 'var(--text-faint)',
                  border: '1px solid var(--border)',
                  verticalAlign: '2px',
                  cursor: 'pointer',
                }}
                title="Version de l'application — cliquer pour vérifier les mises à jour"
              >
                v{version}
              </button>
            )}
            {checkState === 'checking' && (
              <span
                className="ml-2 text-[10px] font-normal px-1.5 py-0.5 rounded"
                style={{ color: 'var(--text-faint)', verticalAlign: '2px' }}
              >
                Vérification…
              </span>
            )}
            {checkState === 'upToDate' && (
              <span
                className="ml-2 text-[10px] font-normal px-1.5 py-0.5 rounded"
                style={{ color: 'var(--text-faint)', verticalAlign: '2px' }}
              >
                À jour
              </span>
            )}
            {checkState === 'error' && (
              <span
                className="ml-2 text-[10px] font-normal px-1.5 py-0.5 rounded"
                style={{ color: 'var(--text-faint)', verticalAlign: '2px' }}
              >
                Vérification impossible
              </span>
            )}
            {update && (
              <button
                className="ml-2 text-[10px] font-normal px-1.5 py-0.5 rounded"
                style={{
                  color: 'var(--accent-strong)',
                  border: '1px solid var(--accent)',
                  background: 'var(--accent-soft)',
                  verticalAlign: '2px',
                }}
                title={
                  `Version ${update.latestVersion} disponible — ouvrir la page des versions` +
                  (update.notes ? `\n${update.notes}` : '')
                }
                onClick={() => {
                  void invoke('open_url', { url: RELEASES_URL }).catch(() => {});
                }}
              >
                Mise à jour disponible
              </button>
            )}
          </h1>
          <p className="text-xs" style={{ color: 'var(--text-faint)' }}>
            Écouter, découper, cataloguer — atelier d&rsquo;écoute non destructif
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <button
          className="btn"
          onClick={onOpenHelp}
          title="Mode d'emploi"
          aria-label="Mode d'emploi"
          style={{ display: 'flex', alignItems: 'center', padding: '6px 10px' }}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="9.2" stroke="var(--text)" strokeWidth="1.7" />
            <path
              d="M9.6 9.2a2.5 2.5 0 1 1 3.4 2.33c-.8.32-1 .9-1 1.72v.35"
              stroke="var(--text)"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
            <circle cx="12" cy="16.9" r="1.15" fill="var(--text)" />
          </svg>
        </button>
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
              d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"
              stroke="var(--text)"
              strokeWidth="1.7"
              strokeLinejoin="round"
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
