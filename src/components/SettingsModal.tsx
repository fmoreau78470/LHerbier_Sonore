import { useState } from 'react';

import type { Normalization, OutputFormat } from '../types';

interface SettingsModalProps {
  ucsRoot: string;
  onChangeUcsRoot: (root: string) => void;
  outputFormat: OutputFormat;
  onChangeOutputFormat: (format: OutputFormat) => void;
  onClose: () => void;
}

const FORMATS: { value: OutputFormat; label: string }[] = [
  { value: 'source', label: 'Comme la source' },
  { value: 'wav32f', label: 'WAV 32 bits flottant' },
  { value: 'wav24', label: 'WAV 24 bits PCM' },
  { value: 'wav16', label: 'WAV 16 bits PCM' },
  { value: 'flac24', label: 'FLAC 24 bits' },
];

/**
 * Réglages globaux de l'application (destination, format, normalisation,
 * fondus). Persistés en localStorage :
 * - `herbier.ucsRoot` : racine de la bibliothèque en arborescence UCS ;
 * - `herbier.destination` : `pick` (demander le dossier à chaque export)
 *   ou `ucs` (arborescence racine/Catégorie) ;
 * - `herbier.outputFormat`, `herbier.normalizeEnabled`, `herbier.normalization`,
 *   `herbier.targetDb`, `herbier.fadeInMs`, `herbier.fadeOutMs`,
 *   `herbier.nasUser`, `herbier.nasPassword` (partage d'archive protégé).
 */
export default function SettingsModal({
  ucsRoot,
  onChangeUcsRoot,
  outputFormat,
  onChangeOutputFormat,
  onClose,
}: SettingsModalProps) {
  const [askDir, setAskDir] = useState(() => localStorage.getItem('herbier.destination') !== 'ucs');
  const [normalizeEnabled, setNormalizeEnabled] = useState(
    () => localStorage.getItem('herbier.normalizeEnabled') !== '0',
  );
  const [normalization, setNormalization] = useState<Normalization>(() =>
    localStorage.getItem('herbier.normalization') === 'lufs' ? 'lufs' : 'peak',
  );
  const [targetDb, setTargetDb] = useState(() => localStorage.getItem('herbier.targetDb') ?? '-1');
  const [fadeInMs, setFadeInMs] = useState(() => localStorage.getItem('herbier.fadeInMs') ?? '5');
  const [fadeOutMs, setFadeOutMs] = useState(() => localStorage.getItem('herbier.fadeOutMs') ?? '5');
  // Identifiants du partage d'archive (NAS) : utilisés seulement si le
  // déplacement échoue d'abord sans eux. Stockés en clair dans le localStorage.
  const [nasUser, setNasUser] = useState(() => localStorage.getItem('herbier.nasUser') ?? '');
  const [nasPassword, setNasPassword] = useState(
    () => localStorage.getItem('herbier.nasPassword') ?? '',
  );

  const pickRoot = async () => {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const dir = await open({ directory: true, title: 'Racine de la bibliothèque UCS' });
    if (typeof dir === 'string') onChangeUcsRoot(dir);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      data-modal-open="true"
      style={{ background: 'rgba(0, 0, 0, 0.45)' }}
      onClick={onClose}
    >
      <div
        className="panel w-[32rem] max-w-[90vw] p-5 flex flex-col gap-4 overflow-y-auto"
        style={{ background: 'var(--bg-elev)', maxHeight: '85vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold tracking-wide">Paramètres</h2>
          <button
            className="text-lg leading-none"
            style={{ color: 'var(--text-faint)' }}
            title="Fermer"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        {/* Destination */}
        <div>
          <span className="label">Destination des exports</span>
          <label className="flex items-center gap-2 text-sm mt-1" style={{ color: 'var(--text-soft)' }}>
            <input
              type="checkbox"
              checked={askDir}
              onChange={(e) => {
                setAskDir(e.target.checked);
                localStorage.setItem('herbier.destination', e.target.checked ? 'pick' : 'ucs');
              }}
            />
            Choisir le répertoire à chaque export
          </label>
          <p className="text-xs mt-1" style={{ color: 'var(--text-faint)' }}>
            {askDir
              ? 'Une boîte de dialogue demandera le dossier à chaque export.'
              : 'Sans case cochée : arborescence UCS ci-dessous (racine/Catégorie/, créée au besoin).'}
          </p>
          {!askDir && (
            <div className="mt-2">
              <span className="label">Racine de la bibliothèque UCS</span>
              <div className="flex gap-2">
                <input className="input flex-1" readOnly placeholder="Non renseignée" value={ucsRoot} />
                <button className="btn" onClick={pickRoot}>
                  Choisir…
                </button>
                {ucsRoot && (
                  <button
                    className="btn"
                    title="Effacer la racine"
                    onClick={() => onChangeUcsRoot('')}
                  >
                    ×
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2 mt-2">
                <div>
                  <span className="label">Utilisateur du partage (optionnel)</span>
                  <input
                    className="input"
                    value={nasUser}
                    placeholder="Laisser vide si aucun"
                    title="Identifiant pour l’archivage sur un partage protégé (NAS). Stocké en clair dans ce profil."
                    onChange={(e) => {
                      setNasUser(e.target.value);
                      localStorage.setItem('herbier.nasUser', e.target.value);
                    }}
                  />
                </div>
                <div>
                  <span className="label">Mot de passe du partage</span>
                  <input
                    className="input"
                    type="password"
                    value={nasPassword}
                    placeholder="Laisser vide si aucun"
                    title="Mot de passe pour l’archivage sur un partage protégé (NAS). Stocké en clair dans ce profil."
                    onChange={(e) => {
                      setNasPassword(e.target.value);
                      localStorage.setItem('herbier.nasPassword', e.target.value);
                    }}
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Format */}
        <div>
          <span className="label">Format de sortie</span>
          <select
            className="select"
            value={outputFormat}
            onChange={(e) => onChangeOutputFormat(e.target.value as OutputFormat)}
          >
            {FORMATS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
          <p className="text-xs mt-2" style={{ color: 'var(--text-faint)' }}>
            S&rsquo;applique au prochain export ; l&rsquo;extension du nom final suit le format.
          </p>
        </div>

        {/* Normalisation */}
        <div>
          <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--text-soft)' }}>
            <input
              type="checkbox"
              checked={normalizeEnabled}
              onChange={(e) => {
                setNormalizeEnabled(e.target.checked);
                localStorage.setItem('herbier.normalizeEnabled', e.target.checked ? '1' : '0');
              }}
            />
            Normaliser les exports
          </label>
          <div className="grid grid-cols-2 gap-3 mt-2">
            <div>
              <span className="label">Mode</span>
              <select
                className="select"
                value={normalization}
                disabled={!normalizeEnabled}
                onChange={(e) => {
                  const v = e.target.value as Normalization;
                  setNormalization(v);
                  localStorage.setItem('herbier.normalization', v);
                }}
              >
                <option value="peak">Peak (dBFS)</option>
                <option value="lufs">LUFS intégrée</option>
              </select>
            </div>
            <div>
              <span className="label">Cible (dB)</span>
              <input
                className="input"
                type="number"
                step={0.5}
                value={targetDb}
                disabled={!normalizeEnabled}
                onChange={(e) => {
                  setTargetDb(e.target.value);
                  localStorage.setItem('herbier.targetDb', e.target.value);
                }}
              />
            </div>
          </div>
        </div>

        {/* Fondus */}
        <div>
          <span className="label">Micro-fondus à l&rsquo;export</span>
          <p className="text-xs mb-2" style={{ color: 'var(--text-faint)' }}>
            Appliqués à chaque export (entrée et sortie) pour éviter les clics de découpe.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <span className="label">Fondu entrée (ms)</span>
              <input
                className="input"
                type="number"
                min={0}
                max={200}
                value={fadeInMs}
                onChange={(e) => {
                  const v = String(Math.max(0, Math.min(200, Math.round(Number(e.target.value) || 0))));
                  setFadeInMs(v);
                  localStorage.setItem('herbier.fadeInMs', v);
                }}
              />
            </div>
            <div>
              <span className="label">Fondu sortie (ms)</span>
              <input
                className="input"
                type="number"
                min={0}
                max={200}
                value={fadeOutMs}
                onChange={(e) => {
                  const v = String(Math.max(0, Math.min(200, Math.round(Number(e.target.value) || 0))));
                  setFadeOutMs(v);
                  localStorage.setItem('herbier.fadeOutMs', v);
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
