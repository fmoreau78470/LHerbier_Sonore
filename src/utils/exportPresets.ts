import type { Normalization, OutputFormat } from '../types';

/**
 * Réglages d'export portés par un préréglage. Ce sont exactement les clés
 * persistées par les Paramètres : appliquer un préréglage écrit ces clés et
 * notifie `herbier:settings`, de sorte que la modale Paramètres, le badge
 * « HPF … » du panneau de catalogage et la commande Rust `export_region`
 * (qui relit le localStorage au clic) reflètent les valeurs du préréglage.
 */
export interface ExportPresetSettings {
  format: OutputFormat;
  /** Passe-haut à l'export, en Hz (0 = désactivé). */
  highPassHz: number;
  /** 'off' = pas de normalisation ; sinon crête (dBFS) ou intensité (LUFS). */
  normalization: 'off' | 'peak' | 'lufs';
  /** Cible de normalisation, en dB. */
  targetDb: number;
  fadeInMs: number;
  fadeOutMs: number;
}

export interface ExportPreset extends ExportPresetSettings {
  id: string;
  name: string;
  /** Les préréglages intégrés ne sont pas supprimables. */
  custom: boolean;
}

/** Préréglages personnalisés (`herbier.exportPresets`, JSON). */
const PRESETS_KEY = 'herbier.exportPresets';
/** Dernier préréglage appliqué (`herbier.activePresetId`). */
const ACTIVE_KEY = 'herbier.activePresetId';

const BUILT_IN_PRESETS: ExportPreset[] = [
  {
    id: 'builtin-archive-brut',
    name: 'Brut / Archive · Comme la source',
    format: 'source',
    highPassHz: 0,
    normalization: 'off',
    targetDb: -1,
    fadeInMs: 5,
    fadeOutMs: 5,
    custom: false,
  },
  {
    id: 'builtin-vent-hpf80',
    name: 'Nettoyage vent HPF 80 Hz · -1 dBFS',
    format: 'source',
    highPassHz: 80,
    normalization: 'peak',
    targetDb: -1,
    fadeInMs: 5,
    fadeOutMs: 5,
    custom: false,
  },
  {
    id: 'builtin-diffusion-lufs',
    name: 'Diffusion / Montage · -14 LUFS',
    format: 'source',
    highPassHz: 0,
    normalization: 'lufs',
    targetDb: -14,
    fadeInMs: 10,
    fadeOutMs: 10,
    custom: false,
  },
];

/** Préréglages intégrés (toujours présents, non supprimables). */
export const getBuiltInPresets = (): ExportPreset[] => BUILT_IN_PRESETS;

/** Préréglages personnalisés enregistrés (liste triée par ordre de création). */
export function loadCustomPresets(): ExportPreset[] {
  try {
    const raw = localStorage.getItem(PRESETS_KEY);
    const value = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(value)) return [];
    return value.filter(
      (p): p is ExportPreset =>
        p !== null &&
        typeof p === 'object' &&
        typeof p.id === 'string' &&
        typeof p.name === 'string' &&
        typeof p.format === 'string' &&
        typeof p.highPassHz === 'number' &&
        typeof p.normalization === 'string' &&
        typeof p.targetDb === 'number' &&
        typeof p.fadeInMs === 'number' &&
        typeof p.fadeOutMs === 'number',
    ).map((p) => ({ ...p, custom: true }));
  } catch {
    return [];
  }
}

/** Tous les préréglages, intégrés d'abord puis personnalisés. */
export function getAllPresets(): ExportPreset[] {
  return [...BUILT_IN_PRESETS, ...loadCustomPresets()];
}

export function getActivePresetId(): string | null {
  return localStorage.getItem(ACTIVE_KEY);
}

export function setActivePresetId(id: string): void {
  localStorage.setItem(ACTIVE_KEY, id);
}

/** Réglages d'export actuellement persistés (même lecture que l'export). */
export function readCurrentExportSettings(): ExportPresetSettings {
  const normalizationEnabled = localStorage.getItem('herbier.normalizeEnabled') !== '0';
  const savedNormalization = localStorage.getItem('herbier.normalization');
  const targetDb = Number(localStorage.getItem('herbier.targetDb') ?? '-1');
  return {
    format:
      (localStorage.getItem('herbier.outputFormat') as OutputFormat | null) ?? 'source',
    highPassHz: Number(localStorage.getItem('herbier.highPassFreq') ?? '0') || 0,
    normalization: normalizationEnabled
      ? savedNormalization === 'lufs'
        ? 'lufs'
        : 'peak'
      : 'off',
    targetDb: Number.isFinite(targetDb) ? targetDb : -1,
    fadeInMs: Number(localStorage.getItem('herbier.fadeInMs') ?? '5') || 0,
    fadeOutMs: Number(localStorage.getItem('herbier.fadeOutMs') ?? '5') || 0,
  };
}

/**
 * Applique un préréglage : écrit chaque clé dans le localStorage (les mêmes
 * que la modale Paramètres) puis notifie `herbier:settings` pour resynchroniser
 * le badge HPF et le format de sortie de l'application. Mémorise aussi le
 * dernier préréglage utilisé.
 */
export function applyPreset(preset: ExportPreset): void {
  localStorage.setItem('herbier.outputFormat', preset.format);
  localStorage.setItem('herbier.highPassFreq', String(preset.highPassHz));
  localStorage.setItem('herbier.normalizeEnabled', preset.normalization === 'off' ? '0' : '1');
  if (preset.normalization !== 'off') {
    localStorage.setItem('herbier.normalization', preset.normalization === 'lufs' ? 'lufs' : 'peak');
  }
  localStorage.setItem('herbier.targetDb', String(preset.targetDb));
  localStorage.setItem('herbier.fadeInMs', String(preset.fadeInMs));
  localStorage.setItem('herbier.fadeOutMs', String(preset.fadeOutMs));
  setActivePresetId(preset.id);
  window.dispatchEvent(new Event('herbier:settings'));
}

/** Enregistre les réglages courants comme nouveau préréglage personnalisé. */
export function saveCurrentAsPreset(name: string): ExportPreset {
  const trimmed = name.trim().slice(0, 40);
  const preset: ExportPreset = {
    id: `custom-${Date.now().toString(36)}`,
    name: trimmed === '' ? 'Préréglage' : trimmed,
    ...readCurrentExportSettings(),
    custom: true,
  };
  const presets = [...loadCustomPresets(), preset];
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(presets));
  } catch {
    // Stockage indisponible : le préréglage restera valable pour la session.
  }
  setActivePresetId(preset.id);
  return preset;
}

/** Supprime un préréglage personnalisé (sans effet sur les intégrés). */
export function deleteCustomPreset(id: string): void {
  const presets = loadCustomPresets().filter((p) => p.id !== id);
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(presets));
  } catch {
    // Stockage indisponible : la suppression restera valable pour la session.
  }
  if (getActivePresetId() === id) {
    localStorage.removeItem(ACTIVE_KEY);
  }
}

/** Deux jeux de réglages décrivent-ils exactement le même état d'export ? */
export function settingsMatch(a: ExportPresetSettings, b: ExportPresetSettings): boolean {
  return (
    a.format === b.format &&
    a.highPassHz === b.highPassHz &&
    a.normalization === b.normalization &&
    a.targetDb === b.targetDb &&
    a.fadeInMs === b.fadeInMs &&
    a.fadeOutMs === b.fadeOutMs
  );
}

const FORMAT_SHORT: Record<OutputFormat, string> = {
  source: 'Source',
  wav32f: 'WAV 32f',
  wav24: 'WAV 24b',
  wav16: 'WAV 16b',
  flac24: 'FLAC 24b',
};

/** Résumé compact d'un préréglage pour le menu (« WAV 24b · HPF 80 Hz · Crête -1 dBFS »). */
export function describePreset(preset: ExportPresetSettings): string {
  const parts = [FORMAT_SHORT[preset.format]];
  if (preset.highPassHz > 0) parts.push(`HPF ${preset.highPassHz} Hz`);
  if (preset.normalization === 'off') {
    parts.push('sans normalisation');
  } else if (preset.normalization === 'lufs') {
    parts.push(`${preset.targetDb} LUFS`);
  } else {
    parts.push(`Crête ${preset.targetDb} dBFS`);
  }
  if (preset.fadeInMs > 0 || preset.fadeOutMs > 0) {
    parts.push(`fondus ${preset.fadeInMs}/${preset.fadeOutMs} ms`);
  }
  return parts.join(' · ');
}

/** Type prêt à l'emploi pour les modes de normalisation du menu. */
export type PresetNormalization = Exclude<Normalization, 'none'>;
