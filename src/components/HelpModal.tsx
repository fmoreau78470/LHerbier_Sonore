import { useEffect, useState } from 'react';

import { renderMarkdown } from '../utils/markdown';

interface HelpModalProps {
  onClose: () => void;
}

let cachedHtml: string | null = null;

/**
 * Mode d'emploi : affiche `public/mode-emploi.md` (le même fichier que celui
 * rendu sur GitHub), récupéré une seule fois puis mis en cache pour la
 * session.
 */
export default function HelpModal({ onClose }: HelpModalProps) {
  const [html, setHtml] = useState<string | null>(cachedHtml);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (cachedHtml) return;
    let cancelled = false;
    fetch(`${import.meta.env.BASE_URL}mode-emploi.md`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then((md) => {
        cachedHtml = renderMarkdown(md);
        if (!cancelled) setHtml(cachedHtml);
      })
      .catch(() => {
        if (!cancelled) setError("Impossible de charger le mode d'emploi.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      data-modal-open="true"
      style={{ background: 'rgba(0, 0, 0, 0.45)' }}
      onClick={onClose}
    >
      <div
        className="panel w-[44rem] max-w-[92vw] p-6 flex flex-col overflow-y-auto"
        style={{ background: 'var(--bg-elev)', maxHeight: '88vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-semibold tracking-wide">Mode d&rsquo;emploi</h2>
          <button
            className="text-lg leading-none"
            style={{ color: 'var(--text-faint)' }}
            title="Fermer (Échap)"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        {error && (
          <p className="text-xs" style={{ color: 'var(--danger)' }}>
            {error}
          </p>
        )}
        {!html && !error && (
          <p className="text-xs" style={{ color: 'var(--text-faint)' }}>
            Chargement…
          </p>
        )}
        {html && <div className="help-doc" dangerouslySetInnerHTML={{ __html: html }} />}
      </div>
    </div>
  );
}
