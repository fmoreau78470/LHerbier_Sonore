import { useState } from 'react';

import type { Normalization, OutputFormat } from '../types';
import Knob from './Knob';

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

/** Positions du potard NORM des exports (off = pas de normalisation). */
const EXPORT_NORM_MODES: { value: 'off' | 'dbfs' | 'lufs'; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'dbfs', label: 'dBFS' },
  { value: 'lufs', label: 'LUFS' },
];

/** Bornes du potard CIBLE des exports, en dB. */
const EXPORT_TARGET_MIN_DB = -36;
const EXPORT_TARGET_MAX_DB = 0;

/** Positions du potard passe-haut des exports, en Hz (0 = désactivé). */
const EXPORT_HPF_POSITIONS = [0, 80, 100, 120];

/**
 * Réglages globaux de l'application (destination, format, normalisation,
 * fondus). Persistés en localStorage :
 * - `herbier.ucsRoot` : racine de la bibliothèque en arborescence UCS ;
 * - `herbier.destination` : `pick` (demander le dossier à chaque export)
 *   ou `ucs` (arborescence racine/Catégorie) ;
 * - `herbier.outputFormat`, `herbier.normalizeEnabled`, `herbier.normalization`,
 *   `herbier.targetDb`, `herbier.fadeInMs`, `herbier.fadeOutMs`,
 *   `herbier.highPassFreq` (coupe-bas à l'export, '0' = désactivé),
 *   `herbier.nasUser`, `herbier.nasPassword` (partage d'archive protégé),
 *   `herbier.meterHeight` (hauteur du vu-mètre du rack, px),
 *   `herbier.rackFloating` ('1' = rack en palette flottante).
 */
export default function SettingsModal({
  ucsRoot,
  onChangeUcsRoot,
  outputFormat,
  onChangeOutputFormat,
  onClose,
}: SettingsModalProps) {
  const [askDir, setAskDir] = useState(() => localStorage.getItem('herbier.destination') !== 'ucs');
  // Onglet actif : 'sortie' (destination, format) ou 'audio' (fondus, passe-haut, normalisation).
  const [tab, setTab] = useState<'sortie' | 'audio' | 'interface'>('sortie');
  const [normalizeEnabled, setNormalizeEnabled] = useState(
    () => localStorage.getItem('herbier.normalizeEnabled') !== '0',
  );
  const [normalization, setNormalization] = useState<Normalization>(() =>
    localStorage.getItem('herbier.normalization') === 'lufs' ? 'lufs' : 'peak',
  );
  const [targetDb, setTargetDb] = useState(() => localStorage.getItem('herbier.targetDb') ?? '-1');
  const [fadeInMs, setFadeInMs] = useState(() => localStorage.getItem('herbier.fadeInMs') ?? '5');
  const [fadeOutMs, setFadeOutMs] = useState(() => localStorage.getItem('herbier.fadeOutMs') ?? '5');
  // Coupe-bas à l'export, en Hz ('0' = désactivé). Notifié aux autres
  // composants (badge du panneau de catalogage) par l'événement
  // `herbier:settings`.
  const [highPassFreq, setHighPassFreq] = useState(
    () => localStorage.getItem('herbier.highPassFreq') ?? '0',
  );
  // Identifiants du partage d'archive (NAS) : utilisés seulement si le
  // déplacement échoue d'abord sans eux. Stockés en clair dans le localStorage.
  const [nasUser, setNasUser] = useState(() => localStorage.getItem('herbier.nasUser') ?? '');
  const [nasPassword, setNasPassword] = useState(
    () => localStorage.getItem('herbier.nasPassword') ?? '',
  );
  // Réglages « Interface » : hauteur du vu-mètre du rack audio (px, 120 à
  // 280) et rack en palette flottante. Notifiés par `herbier:settings`.
  const [meterHeight, setMeterHeight] = useState(
    () => localStorage.getItem('herbier.meterHeight') ?? '168',
  );
  const [rackFloating, setRackFloating] = useState(
    () => localStorage.getItem('herbier.rackFloating') === '1',
  );

  // Mode de normalisation dérivé (Off / dBFS / LUFS) pour le potard NORM.
  // « Off » reste persisté via `herbier.normalizeEnabled`.
  const normMode: 'off' | 'dbfs' | 'lufs' = normalizeEnabled
    ? normalization === 'lufs'
      ? 'lufs'
      : 'dbfs'
    : 'off';
  const setNormMode = (mode: 'off' | 'dbfs' | 'lufs') => {
    if (mode === 'off') {
      setNormalizeEnabled(false);
      localStorage.setItem('herbier.normalizeEnabled', '0');
      return;
    }
    setNormalizeEnabled(true);
    localStorage.setItem('herbier.normalizeEnabled', '1');
    const norm: Normalization = mode === 'lufs' ? 'lufs' : 'peak';
    setNormalization(norm);
    localStorage.setItem('herbier.normalization', norm);
  };

  // Cible de normalisation, bornée au potard (pas de 0,5 dB).
  const targetNum = Number.isFinite(Number(targetDb)) ? Number(targetDb) : -1;
  const setTargetDbValue = (db: number) => {
    const s = String(db);
    setTargetDb(s);
    localStorage.setItem('herbier.targetDb', s);
  };

  // Fondus d'export, en millisecondes entières (0 à 200).
  const fadeIn = Number(fadeInMs) || 0;
  const setFadeInValue = (ms: number) => {
    const s = String(ms);
    setFadeInMs(s);
    localStorage.setItem('herbier.fadeInMs', s);
  };
  const fadeOut = Number(fadeOutMs) || 0;
  const setFadeOutValue = (ms: number) => {
    const s = String(ms);
    setFadeOutMs(s);
    localStorage.setItem('herbier.fadeOutMs', s);
  };

  // Passe-haut des exports : index du potard, en Hz.
  const hpfHz = Number(highPassFreq) || 0;
  const hpfIdx = Math.max(0, EXPORT_HPF_POSITIONS.indexOf(hpfHz));
  const setHpfHz = (hz: number) => {
    const s = String(hz);
    setHighPassFreq(s);
    localStorage.setItem('herbier.highPassFreq', s);
    window.dispatchEvent(new Event('herbier:settings'));
  };

  // Hauteur du vu-mètre du rack audio, bornée à 120–280 px (pas de 8).
  const setMeterHeightValue = (v: string) => {
    const n = Number(v);
    const s = String(Number.isFinite(n) ? Math.min(280, Math.max(120, Math.round(n / 8) * 8)) : 168);
    setMeterHeight(s);
    localStorage.setItem('herbier.meterHeight', s);
    window.dispatchEvent(new Event('herbier:settings'));
  };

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

        {/* Onglets */}
        <div className="flex gap-1 border-b" style={{ borderColor: 'var(--border)' }}>
          {(
            [
              ['sortie', 'Destination & format'],
              ['audio', 'Réglages audio'],
              ['interface', 'Interface'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              className="px-3 py-1.5 text-xs"
              style={{
                color: tab === key ? 'var(--text)' : 'var(--text-faint)',
                borderBottom: `2px solid ${tab === key ? 'var(--accent-strong)' : 'transparent'}`,
              }}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'sortie' && (
        <>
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
        </>
        )}

        {tab === 'audio' && (
        <>
        {/* Traitement à l'export : fondus, passe-haut, normalisation */}
        <div className="grid grid-cols-3 gap-4 items-start">
          {/* Fondus (gauche) */}
          <div className="flex flex-col items-center">
            <span className="label">Micro-fondus</span>
            <div className="flex gap-3 mt-1">
              <Knob
                topLabel="FONDU E"
                topTitle="Durée du fondu d'entrée, en millisecondes (0 à 200)"
                t={fadeIn / 200}
                onT={(nt) => setFadeInValue(Math.round(nt * 200))}
                dragSensitivity={1 / 200}
                wheelStep={(shift) => (shift ? 1 : 5) / 200}
                resetT={5 / 200}
                bottom={
                  <span className="text-[10px] tabular-nums" style={{ color: fadeIn > 0 ? 'var(--accent-strong)' : 'var(--text-soft)' }}>
                    {fadeIn} ms
                  </span>
                }
              />
              <Knob
                topLabel="FONDU S"
                topTitle="Durée du fondu de sortie, en millisecondes (0 à 200)"
                t={fadeOut / 200}
                onT={(nt) => setFadeOutValue(Math.round(nt * 200))}
                dragSensitivity={1 / 200}
                wheelStep={(shift) => (shift ? 1 : 5) / 200}
                resetT={5 / 200}
                bottom={
                  <span className="text-[10px] tabular-nums" style={{ color: fadeOut > 0 ? 'var(--accent-strong)' : 'var(--text-soft)' }}>
                    {fadeOut} ms
                  </span>
                }
              />
            </div>
            <p className="text-xs mt-1 text-center" style={{ color: 'var(--text-faint)' }}>
              Entrée et sortie, contre les clics de découpe.
            </p>
          </div>

          {/* Passe-haut (centre) */}
          <div className="flex flex-col items-center">
            <span className="label">Passe-haut</span>
            <div className="mt-1">
              <Knob
                topLabel="HPF"
                topTitle="Coupe-bas appliqué uniquement à l'export d'un extrait"
                t={hpfIdx / (EXPORT_HPF_POSITIONS.length - 1)}
                onT={(nt) => setHpfHz(EXPORT_HPF_POSITIONS[Math.round(nt * (EXPORT_HPF_POSITIONS.length - 1))])}
                dragSensitivity={1 / (EXPORT_HPF_POSITIONS.length - 1) / 18}
                wheelStep={() => 1 / (EXPORT_HPF_POSITIONS.length - 1)}
                resetT={0}
                ticks={EXPORT_HPF_POSITIONS.length}
                bottom={
                  <span
                    className="text-[10px] tabular-nums"
                    style={{ color: hpfHz > 0 ? 'var(--accent-strong)' : 'var(--text-soft)' }}
                  >
                    {hpfHz === 0 ? 'Désactivé' : `${hpfHz} Hz`}
                  </span>
                }
              />
            </div>
            <p className="text-xs mt-1 text-center" style={{ color: 'var(--text-faint)' }}>
              Coupe le grave à l&rsquo;export seulement (vent, manipulations) ;
              la normalisation tient compte du filtrage.
            </p>
          </div>

          {/* Normalisation (droite) */}
          <div className="flex flex-col items-center">
            <span className="label">Normalisation</span>
            <div className="flex gap-3 mt-1">
              <Knob
                topLabel="NORM"
                topTitle="Normalisation des exports : désactivée, crête (dBFS) ou intensité intégrée (LUFS)"
                t={EXPORT_NORM_MODES.findIndex((m) => m.value === normMode) / (EXPORT_NORM_MODES.length - 1)}
                onT={(nt) =>
                  setNormMode(EXPORT_NORM_MODES[Math.round(nt * (EXPORT_NORM_MODES.length - 1))].value)
                }
                dragSensitivity={1 / (EXPORT_NORM_MODES.length - 1) / 24}
                wheelStep={() => 1 / (EXPORT_NORM_MODES.length - 1)}
                resetT={0}
                ticks={EXPORT_NORM_MODES.length}
                bottom={
                  <span
                    className="text-[10px] tabular-nums"
                    style={{ color: normMode !== 'off' ? 'var(--accent-strong)' : 'var(--text-soft)' }}
                  >
                    {EXPORT_NORM_MODES[EXPORT_NORM_MODES.findIndex((m) => m.value === normMode)].label}
                  </span>
                }
              />
              <Knob
                topLabel="CIBLE"
                topTitle="Niveau cible de la normalisation des exports (dBFS ou LUFS selon le mode)"
                t={(targetNum - EXPORT_TARGET_MIN_DB) / (EXPORT_TARGET_MAX_DB - EXPORT_TARGET_MIN_DB)}
                onT={(nt) =>
                  setTargetDbValue(
                    Math.min(
                      EXPORT_TARGET_MAX_DB,
                      Math.max(
                        EXPORT_TARGET_MIN_DB,
                        Math.round((EXPORT_TARGET_MIN_DB + nt * (EXPORT_TARGET_MAX_DB - EXPORT_TARGET_MIN_DB)) * 2) / 2,
                      ),
                    ),
                  )
                }
                dragSensitivity={0.5 / (EXPORT_TARGET_MAX_DB - EXPORT_TARGET_MIN_DB)}
                wheelStep={(shift) => (shift ? 0.1 : 0.5) / (EXPORT_TARGET_MAX_DB - EXPORT_TARGET_MIN_DB)}
                resetT={((normMode === 'lufs' ? -14 : -1) - EXPORT_TARGET_MIN_DB) / (EXPORT_TARGET_MAX_DB - EXPORT_TARGET_MIN_DB)}
                disabled={normMode === 'off'}
                bottom={
                  <span className="text-[10px] tabular-nums" style={{ color: 'var(--text-soft)' }}>
                    {targetNum.toFixed(1).replace('.', ',')}
                  </span>
                }
              />
            </div>
            <p className="text-xs mt-1 text-center" style={{ color: 'var(--text-faint)' }}>
              Crête (dBFS) ou intensité (LUFS), en fin de chaîne. Double-clic
              CIBLE : −1 dBFS / −14 LUFS.
            </p>
          </div>
        </div>
        </>
        )}

        {tab === 'interface' && (
        <>
        {/* Hauteur des vu-mètres */}
        <div>
          <span className="label">Hauteur des vu-mètres</span>
          <div className="flex items-center gap-3 mt-1">
            <input
              type="range"
              min={120}
              max={280}
              step={8}
              value={meterHeight}
              onChange={(e) => setMeterHeightValue(e.target.value)}
              className="flex-1"
              style={{ accentColor: 'var(--accent-strong)' }}
            />
            <span
              className="text-xs tabular-nums"
              style={{ color: 'var(--text-soft)', minWidth: '3.5em', textAlign: 'right' }}
            >
              {meterHeight} px
            </span>
          </div>
          <p className="text-xs mt-1" style={{ color: 'var(--text-faint)' }}>
            Hauteur des barres de niveau affichées à droite de la forme d&apos;onde, une par voie.
          </p>
        </div>

        {/* Palette flottante */}
        <div>
          <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--text-soft)' }}>
            <input
              type="checkbox"
              checked={rackFloating}
              onChange={(e) => {
                setRackFloating(e.target.checked);
                localStorage.setItem('herbier.rackFloating', e.target.checked ? '1' : '0');
                window.dispatchEvent(new Event('herbier:settings'));
              }}
            />
            Rack flottant et repliable
          </label>
          <p className="text-xs mt-1" style={{ color: 'var(--text-faint)' }}>
            Détache le rack de la zone d&apos;en-tête : bande horizontale déplaçable par la poignée ⠿,
            repliable sur sa barre de titre (▸ / ▾), position mémorisée.
          </p>
        </div>
        </>
        )}
      </div>
    </div>
  );
}
