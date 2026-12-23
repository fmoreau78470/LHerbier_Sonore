import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import type { AudioMetadata } from '../types';
import {
  filterUcsIndex,
  type QuickFilters,
  type UcsIndexEntry,
} from '../utils/searchQuery';
import { formatDuration } from '../utils/ucsHelpers';

const ROOTS_KEY = 'herbier.roots';
const UCS_ROOT_KEY = 'herbier.ucsRoot';

/** Format renvoyé par la commande Tauri index_ucs. */
interface RawUcsIndexEntry extends UcsIndexEntry {
  path: string;
  fileName?: string;
  parentDir?: string;
  mtime?: number;
  size?: number;
  folderMismatch?: boolean;
  durationSec?: number;
  tags?: Record<string, string>;
}

interface UcsIndexResult {
  entries?: RawUcsIndexEntry[];
}

interface UcsSearchEntry extends UcsIndexEntry {
  path: string;
  fileName: string;
  folderMismatch: boolean;
  durationSec?: number;
  mtime?: number;
  size?: number;
}

interface FilterText {
  catId: string;
  category: string;
  microphone: string;
  location: string;
  sourceId: string;
  micPerspective: string;
}

const EMPTY_FILTER_TEXT: FilterText = {
  catId: '',
  category: '',
  microphone: '',
  location: '',
  sourceId: '',
  micPerspective: '',
};

function baseName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path;
}

function cleanTag(value: string | undefined): string | undefined {
  const cleaned = value?.trim();
  return cleaned && cleaned !== '...' ? cleaned : undefined;
}

/** Les balises peuvent varier en casse selon le format du fichier. */
function tagValue(tags: Record<string, string> | undefined, key: string): string | undefined {
  if (!tags) return undefined;
  const found = Object.entries(tags).find(([name]) => name.toUpperCase() === key);
  return found?.[1];
}

function keywordsValue(value: string | undefined): string[] | undefined {
  const cleaned = cleanTag(value);
  if (!cleaned) return undefined;
  const keywords = cleaned
    .split(',')
    .map((keyword) => keyword.trim())
    .filter(Boolean);
  return keywords.length > 0 ? keywords : undefined;
}

function validDuration(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

/** Aplatie les entrées Tauri pour les champs utilisés par searchQuery.ts. */
function normalizeEntry(raw: RawUcsIndexEntry): UcsSearchEntry {
  const tags = raw.tags;
  return {
    path: raw.path,
    fileName: raw.fileName || baseName(raw.path),
    catId: cleanTag(tagValue(tags, 'UCS_CATID')) || raw.catId,
    userCategory: raw.userCategory,
    categoryFr: cleanTag(tagValue(tags, 'UCS_CATEGORY')),
    subCategoryFr: cleanTag(tagValue(tags, 'UCS_SUBCATEGORY')),
    fxName: raw.fxName,
    keywords: keywordsValue(tagValue(tags, 'UCS_KEYWORDS')),
    creatorId: raw.creatorId,
    sourceId: raw.sourceId,
    location: cleanTag(tagValue(tags, 'UCS_LOCATION')),
    recorder: raw.recorder,
    microphone: cleanTag(tagValue(tags, 'UCS_MICROPHONE')) || raw.microphone,
    micPerspective: cleanTag(tagValue(tags, 'UCS_MICPERSPECTIVE')),
    description: cleanTag(tagValue(tags, 'COMMENT')),
    folderMismatch: raw.folderMismatch === true,
    durationSec: validDuration(raw.durationSec),
    mtime: raw.mtime,
    size: raw.size,
  };
}

function loadSavedRoots(): string[] {
  try {
    const raw = localStorage.getItem(ROOTS_KEY);
    const value: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(value)
      ? value.filter(
          (item): item is string => typeof item === 'string' && item.trim().length > 0,
        )
      : [];
  } catch {
    return [];
  }
}

/** La racine des Paramètres est prioritaire ; sinon on reuse les dossiers Import. */
function rootsForIndex(ucsRoot: string): string[] {
  let configuredRoot = ucsRoot.trim();
  if (!configuredRoot) {
    try {
      configuredRoot = (localStorage.getItem(UCS_ROOT_KEY) ?? '').trim();
    } catch {
      configuredRoot = '';
    }
  }
  return configuredRoot ? [configuredRoot] : loadSavedRoots();
}

function toQuickFilters(values: FilterText): QuickFilters {
  return {
    catId: values.catId || undefined,
    category: values.category || undefined,
    microphone: values.microphone || undefined,
    location: values.location || undefined,
    sourceId: values.sourceId || undefined,
    micPerspective: values.micPerspective || undefined,
  };
}

interface FilterOptions {
  catId: string[];
  category: string[];
  microphone: string[];
  location: string[];
  sourceId: string[];
  micPerspective: string[];
}

function distinctSorted(values: Array<string | undefined>): string[] {
  const set = new Set<string>();
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) set.add(trimmed);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'fr'));
}

/** Valeurs distinctes déjà présentes dans l'index, pour les suggestions. */
function deriveFilterOptions(entries: UcsSearchEntry[]): FilterOptions {
  return {
    catId: distinctSorted(entries.map((e) => e.catId)),
    category: distinctSorted(
      entries.flatMap((e) => [e.catId, e.userCategory, e.categoryFr, e.subCategoryFr]),
    ),
    microphone: distinctSorted(entries.map((e) => e.microphone)),
    location: distinctSorted(entries.map((e) => e.location)),
    sourceId: distinctSorted(entries.map((e) => e.sourceId)),
    micPerspective: distinctSorted(entries.map((e) => e.micPerspective)),
  };
}

interface FilterInputProps {
  label: string;
  value: string;
  placeholder: string;
  options: string[];
  onChange: (value: string) => void;
}

function FilterInput({ label, value, placeholder, options, onChange }: FilterInputProps) {
  const listId = useId();
  return (
    <label className="block min-w-0">
      <span className="label mb-1">{label}</span>
      <div className="relative">
        <input
          className="input px-2 py-1 text-xs w-full pr-6"
          value={value}
          placeholder={placeholder}
          list={listId}
          onChange={(event) => onChange(event.target.value)}
        />
        {value && (
          <button
            type="button"
            className="absolute right-1 top-1/2 -translate-y-1/2 text-[10px] px-1 py-0.5 rounded hover:bg-[var(--bg-input)]"
            style={{ color: 'var(--text-faint)' }}
            title="Effacer ce filtre"
            onClick={() => onChange('')}
          >
            ×
          </button>
        )}
      </div>
      <datalist id={listId}>
        {options.map((option) => (
          <option key={option} value={option} />
        ))}
      </datalist>
    </label>
  );
}

interface UcsSearchPanelProps {
  /** Racine UCS des Paramètres ; à vide, les dossiers mémorisés sont utilisés. */
  ucsRoot?: string;
  /** « Ouvrir dans l'atelier » : charger le fichier dans le lecteur principal. */
  onOpenInWorkshop?: (path: string) => void;
  /** false quand le panneau est masqué (onglet Import) : coupe la pré-écoute. */
  active?: boolean;
}

/**
 * Recherche dans l'index UCS et pré-écoute autonome des résultats filtrés.
 * Toute lecture est déclenchée par un bouton : la frappe ne lance jamais de lecture.
 */
export default function UcsSearchPanel({ ucsRoot = '', onOpenInWorkshop, active = true }: UcsSearchPanelProps) {
  const [entries, setEntries] = useState<UcsSearchEntry[]>([]);
  const [indexing, setIndexing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filterText, setFilterText] = useState<FilterText>(() => ({
    ...EMPTY_FILTER_TEXT,
  }));
  const [currentPath, setCurrentPath] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [autoPlay, setAutoPlay] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [probedDurations, setProbedDurations] = useState<Record<string, number>>({});
  const [actionStatus, setActionStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [savingAs, setSavingAs] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const currentPathRef = useRef<string | null>(null);
  const autoPlayRef = useRef(false);
  const mountedRef = useRef(true);
  const indexRequestRef = useRef(0);
  const durationRequestsRef = useRef(new Set<string>());

  currentPathRef.current = currentPath;
  autoPlayRef.current = autoPlay;

  const quickFilters = useMemo(() => toQuickFilters(filterText), [filterText]);
  const hasActiveFilters = useMemo(
    () => Object.values(filterText).some((value) => value.trim() !== ''),
    [filterText],
  );
  const filterOptions = useMemo(() => deriveFilterOptions(entries), [entries]);
  const filteredEntries = useMemo(
    () => filterUcsIndex(entries, query, quickFilters),
    [entries, query, quickFilters],
  );
  const filteredRef = useRef(filteredEntries);
  filteredRef.current = filteredEntries;
  const currentEntry = useMemo(
    () => entries.find((entry) => entry.path === currentPath) ?? null,
    [entries, currentPath],
  );

  const runIndex = useCallback(
    async (reindex: boolean) => {
      const roots = rootsForIndex(ucsRoot);
      if (roots.length === 0) {
        indexRequestRef.current += 1;
        setEntries([]);
        setIndexing(false);
        setError('Aucune racine UCS : renseignez-la dans les Paramètres ou ajoutez des dossiers en Import.');
        return;
      }

      const request = ++indexRequestRef.current;
      setIndexing(true);
      setError(null);
      try {
        const result = await invoke<UcsIndexResult>('index_ucs', { roots, reindex });
        if (request !== indexRequestRef.current) return;
        if (reindex) durationRequestsRef.current.clear();
        setEntries((result.entries ?? []).map(normalizeEntry));
      } catch (err) {
        if (request === indexRequestRef.current) {
          setError(`Indexation impossible : ${String(err)}`);
        }
      } finally {
        if (request === indexRequestRef.current) setIndexing(false);
      }
    },
    [ucsRoot],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      indexRequestRef.current += 1;
      audioRef.current?.pause();
    };
  }, []);

  // Au montage : afficher immédiatement le cache `ucs_index.json` via
  // load_ucs_index, sans rescanner les dossiers. index_ucs n'est déclenché
  // automatiquement que si le cache est vide (ou illisible) ; sinon seul le
  // bouton « Réindexer » relance le scan.
  useEffect(() => {
    const request = ++indexRequestRef.current;
    let cancelled = false;
    void (async () => {
      try {
        const cached = await invoke<RawUcsIndexEntry[]>('load_ucs_index');
        if (cancelled || request !== indexRequestRef.current) return;
        const normalized = cached.map(normalizeEntry);
        setEntries(normalized);
        setError(null);
        if (normalized.length > 0) return;
      } catch {
        // Cache illisible : on retombe sur une indexation complète.
      }
      if (!cancelled && request === indexRequestRef.current) void runIndex(false);
    })();
    return () => {
      cancelled = true;
      indexRequestRef.current += 1;
    };
  }, [runIndex]);

  // Le backend d'index ne renvoie pas la durée : on la récupère par le probe
  // existant, quatre fichiers à la fois, sans bloquer la recherche.
  useEffect(() => {
    const pending = entries.filter((entry) => {
      if (entry.durationSec !== undefined) return false;
      const key = `${entry.path}|${entry.mtime ?? 0}|${entry.size ?? 0}`;
      if (durationRequestsRef.current.has(key)) return false;
      durationRequestsRef.current.add(key);
      return true;
    });
    if (pending.length === 0) return;

    const queue = [...pending];
    const worker = async () => {
      while (queue.length > 0) {
        const entry = queue.shift();
        if (!entry) return;
        try {
          const metadata = await invoke<AudioMetadata>('probe_audio', { path: entry.path });
          const duration = validDuration(metadata.durationSec);
          if (duration !== undefined && mountedRef.current) {
            setProbedDurations((current) => ({
              ...current,
              [entry.path]: duration,
            }));
          }
        } catch {
          // La durée restera inconnue ; les métadonnées audio la compléteront à la lecture.
        }
      }
    };
    void Promise.all(
      Array.from({ length: Math.min(4, queue.length) }, () => worker()),
    );
  }, [entries]);

  const stopPlayback = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      try {
        audio.currentTime = 0;
      } catch {
        // Aucun média chargé : la position est déjà à zéro.
      }
    }
    currentPathRef.current = null;
    setCurrentPath(null);
    setPlaying(false);
  }, []);

  // Panneau masqué (onglet Import) : coupe simplement la pré-écoute.
  useEffect(() => {
    if (!active) stopPlayback();
  }, [active, stopPlayback]);

  useEffect(() => {
    if (currentPath && !entries.some((entry) => entry.path === currentPath)) {
      stopPlayback();
    }
  }, [entries, currentPath, stopPlayback]);

  /** « Ouvrir dans l'atelier » : coupe la pré-écoute, remonte au parent. */
  const handleOpenInWorkshop = useCallback(
    (entry: UcsSearchEntry) => {
      stopPlayback();
      onOpenInWorkshop?.(entry.path);
    },
    [stopPlayback, onOpenInWorkshop],
  );

  /** « Enregistrer sous… » : copie tel quel vers un dossier choisi. */
  const handleSaveAs = useCallback(async (entry: UcsSearchEntry) => {
    setActionStatus(null);
    setSavingAs(true);
    try {
      const dir = await openDialog({
        directory: true,
        title: 'Enregistrer sous…',
      });
      if (typeof dir !== 'string') return;
      const result = await invoke<{
        newPath: string;
        metadataUpdated: boolean;
        warning: string | null;
      }>('copy_source', {
        srcPath: entry.path,
        destDir: dir,
        username: null,
        password: null,
      });
      setActionStatus({
        kind: result.warning ? 'err' : 'ok',
        text: result.warning
          ? `Copié, mais ${result.warning}`
          : `Copié : ${result.newPath}`,
      });
    } catch (err) {
      setActionStatus({ kind: 'err', text: `Échec de la copie : ${String(err)}` });
    } finally {
      setSavingAs(false);
    }
  }, []);

  const handlePlayFailure = useCallback((err: unknown) => {
    if ((err as { name?: string } | null)?.name === 'AbortError') return;
    setPlaying(false);
    setPlaybackError(`Lecture impossible : ${String(err)}`);
  }, []);

  const playEntry = useCallback(
    (entry: UcsSearchEntry) => {
      const audio = audioRef.current;
      if (!audio) return;
      try {
        if (audio.dataset.ucsPath !== entry.path) {
          audio.dataset.ucsPath = entry.path;
          audio.src = convertFileSrc(entry.path);
          audio.load();
        }
        currentPathRef.current = entry.path;
        setCurrentPath(entry.path);
        setPlaybackError(null);
        if (audio.ended) audio.currentTime = 0;
        void audio.play().catch(handlePlayFailure);
      } catch (err) {
        handlePlayFailure(err);
      }
    },
    [handlePlayFailure],
  );

  const toggleEntry = useCallback(
    (entry: UcsSearchEntry) => {
      const audio = audioRef.current;
      if (!audio) return;
      if (currentPathRef.current === entry.path && !audio.paused && !audio.ended) {
        audio.pause();
        return;
      }
      if (currentPathRef.current === entry.path && !audio.ended) {
        setPlaybackError(null);
        void audio.play().catch(handlePlayFailure);
        return;
      }
      playEntry(entry);
    },
    [handlePlayFailure, playEntry],
  );

  const togglePlayback = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const list = filteredRef.current;
    const current = list.find((entry) => entry.path === currentPathRef.current);
    if (!current) {
      if (list[0]) playEntry(list[0]);
      return;
    }
    if (!audio.paused && !audio.ended) {
      audio.pause();
      return;
    }
    if (audio.ended) audio.currentTime = 0;
    setPlaybackError(null);
    void audio.play().catch(handlePlayFailure);
  }, [handlePlayFailure, playEntry]);

  const stepPlayback = useCallback(
    (direction: -1 | 1) => {
      const list = filteredRef.current;
      if (list.length === 0) return;
      const index = list.findIndex((entry) => entry.path === currentPathRef.current);
      const nextIndex =
        index < 0
          ? direction === 1
            ? 0
            : list.length - 1
          : Math.min(list.length - 1, Math.max(0, index + direction));
      if (nextIndex !== index) playEntry(list[nextIndex]);
    },
    [playEntry],
  );

  const handleEnded = useCallback(() => {
    setPlaying(false);
    const list = filteredRef.current;
    const index = list.findIndex((entry) => entry.path === currentPathRef.current);
    if (!autoPlayRef.current) return;
    if (index < 0 || index >= list.length - 1) {
      autoPlayRef.current = false;
      setAutoPlay(false);
      return;
    }
    playEntry(list[index + 1]);
  }, [playEntry]);

  /** Une frappe pendant une chaîne auto la met en pause et la désactive. */
  const suspendAutoPlay = useCallback(() => {
    if (!autoPlayRef.current) return;
    autoPlayRef.current = false;
    setAutoPlay(false);
    audioRef.current?.pause();
    setPlaying(false);
  }, []);

  const updateQuery = (value: string) => {
    suspendAutoPlay();
    setQuery(value);
  };

  const updateFilter = (key: keyof FilterText, value: string) => {
    suspendAutoPlay();
    setFilterText((current) => ({ ...current, [key]: value }));
  };

  return (
    <div className="flex flex-col gap-3 flex-1 min-h-0">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold tracking-wide">Recherche UCS</h2>
        <button
          type="button"
          className="btn text-xs"
          disabled={indexing}
          onClick={() => void runIndex(true)}
        >
          {indexing ? 'Indexation…' : 'Réindexer'}
        </button>
      </div>

      <div className="flex items-center justify-between gap-2 text-xs tabular-nums" style={{ color: 'var(--text-faint)' }}>
        <div className="flex items-center gap-3">
          <span>Indexés : {entries.length}</span>
          <span>Filtrés : {filteredEntries.length}</span>
        </div>
        {hasActiveFilters && (
          <button
            type="button"
            className="btn text-[10px] px-1.5 py-0.5 shrink-0"
            style={{ color: 'var(--text-faint)' }}
            onClick={() => {
              suspendAutoPlay();
              setFilterText({ ...EMPTY_FILTER_TEXT });
            }}
          >
            Effacer les filtres
          </button>
        )}
      </div>

      <input
        className="input text-sm"
        value={query}
        placeholder={'Rechercher : pluie, micro, "phrase exacte"…'}
        aria-label="Recherche UCS"
        onChange={(event) => updateQuery(event.target.value)}
      />

      <div className="grid grid-cols-2 gap-2">
        <FilterInput
          label="CatID"
          value={filterText.catId}
          placeholder="ex. AMB"
          options={filterOptions.catId}
          onChange={(value) => updateFilter('catId', value)}
        />
        <FilterInput
          label="Catégorie"
          value={filterText.category}
          placeholder="ex. Ambiance"
          options={filterOptions.category}
          onChange={(value) => updateFilter('category', value)}
        />
        <FilterInput
          label="Microphone"
          value={filterText.microphone}
          placeholder="Modèle"
          options={filterOptions.microphone}
          onChange={(value) => updateFilter('microphone', value)}
        />
        <FilterInput
          label="Location"
          value={filterText.location}
          placeholder="Lieu"
          options={filterOptions.location}
          onChange={(value) => updateFilter('location', value)}
        />
        <FilterInput
          label="SourceID"
          value={filterText.sourceId}
          placeholder="Projet"
          options={filterOptions.sourceId}
          onChange={(value) => updateFilter('sourceId', value)}
        />
        <FilterInput
          label="MicPerspective"
          value={filterText.micPerspective}
          placeholder="Proche, moyenne…"
          options={filterOptions.micPerspective}
          onChange={(value) => updateFilter('micPerspective', value)}
        />
      </div>

      {error && (
        <p className="text-xs leading-relaxed" style={{ color: 'var(--danger)' }}>
          {error}
        </p>
      )}
      {playbackError && (
        <p className="text-xs leading-relaxed" style={{ color: 'var(--danger)' }}>
          {playbackError}
        </p>
      )}
      {actionStatus && (
        <p
          className="text-xs leading-relaxed"
          style={{ color: actionStatus.kind === 'ok' ? 'var(--ok)' : 'var(--danger)' }}
        >
          {actionStatus.text}
        </p>
      )}

      <ul className="flex flex-col gap-1 flex-1 min-h-0 overflow-y-auto">
        {filteredEntries.map((entry) => {
          const isCurrent = currentPath === entry.path;
          const isPlaying = isCurrent && playing;
          const duration = probedDurations[entry.path] ?? entry.durationSec;
          return (
            <li
              key={entry.path}
              className="rounded-lg px-2 py-1.5"
              style={{
                background: isCurrent ? 'var(--accent-soft)' : 'var(--bg-input)',
                border: '1px solid var(--border)',
              }}
            >
              <div className="flex items-start gap-2">
                <button
                  type="button"
                  className="btn text-[11px] px-2 py-1 shrink-0"
                  style={isPlaying ? { color: 'var(--accent-strong)', borderColor: 'var(--accent)' } : undefined}
                  aria-pressed={isPlaying}
                  title={isPlaying ? 'Mettre en pause' : 'Pré-ecouter ce fichier'}
                  onClick={() => toggleEntry(entry)}
                >
                  {isPlaying ? 'Pause' : 'Play'}
                </button>
                <div
                  className="min-w-0 flex-1 cursor-pointer"
                  onDoubleClick={() => handleOpenInWorkshop(entry)}
                  title="Double-clic : ouvrir dans l'atelier"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="shrink-0 text-[10px] font-semibold px-1 py-0.5 rounded"
                      style={{ color: 'var(--accent-strong)', background: 'var(--accent-soft)' }}
                    >
                      {entry.catId || '—'}
                    </span>
                    <span className="truncate text-xs" title={entry.fxName || entry.fileName}>
                      {entry.fxName || entry.fileName}
                    </span>
                    {entry.folderMismatch && (
                      <span
                        className="shrink-0 text-[10px] px-1.5 py-0.5 rounded"
                        style={{ color: 'var(--text-faint)', border: '1px solid var(--border)' }}
                        title="Le dossier parent ne correspond pas au CatID (folderMismatch)"
                      >
                        Dossier ≠
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 mt-0.5 text-[11px] tabular-nums" style={{ color: 'var(--text-faint)' }}>
                    <span>{duration === undefined ? '—' : formatDuration(duration)}</span>
                    <span className="truncate" title={`${entry.microphone ?? ''} — ${entry.location ?? ''}`}>
                      {entry.microphone || '—'} · {entry.location || '—'}
                    </span>
                  </div>
                </div>
                <div className="flex flex-col gap-1 shrink-0">
                  <button
                    type="button"
                    className="btn text-[10px] px-1.5 py-0.5 whitespace-nowrap"
                    title="Ouvrir dans l'atelier (chargement dans le lecteur principal)"
                    onClick={() => handleOpenInWorkshop(entry)}
                  >
                    Atelier
                  </button>
                  <button
                    type="button"
                    className="btn text-[10px] px-1.5 py-0.5 whitespace-nowrap"
                    disabled={savingAs}
                    title="Copier le fichier tel quel vers un dossier choisi"
                    onClick={() => void handleSaveAs(entry)}
                  >
                    {savingAs ? '…' : 'Sous…'}
                  </button>
                </div>
              </div>
            </li>
          );
        })}
        {!indexing && entries.length > 0 && filteredEntries.length === 0 && (
          <li className="px-2 py-2 text-xs" style={{ color: 'var(--text-faint)' }}>
            Aucun résultat pour cette recherche.
          </li>
        )}
        {!indexing && entries.length === 0 && !error && (
          <li className="px-2 py-2 text-xs" style={{ color: 'var(--text-faint)' }}>
            Aucune source indexée.
          </li>
        )}
      </ul>

      {currentEntry && (
        <div className="text-[11px] truncate" style={{ color: 'var(--text-soft)' }} title={currentEntry.path}>
          {currentEntry.catId || '—'} · {currentEntry.fxName || currentEntry.fileName}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
        <button
          type="button"
          className="btn text-[11px] px-2 py-1"
          disabled={filteredEntries.length === 0}
          onClick={() => stepPlayback(-1)}
        >
          Précédent
        </button>
        <button
          type="button"
          className="btn text-[11px] px-2 py-1"
          disabled={filteredEntries.length === 0}
          onClick={togglePlayback}
        >
          {playing ? 'Pause' : 'Play-Pause'}
        </button>
        <button
          type="button"
          className="btn text-[11px] px-2 py-1"
          disabled={filteredEntries.length === 0}
          onClick={() => stepPlayback(1)}
        >
          Suivant
        </button>
        <button type="button" className="btn text-[11px] px-2 py-1" onClick={stopPlayback}>
          Stop
        </button>
        <label className="flex items-center gap-1 text-[11px] ml-auto" style={{ color: 'var(--text-soft)' }}>
          <input
            type="checkbox"
            checked={autoPlay}
            onChange={(event) => {
              autoPlayRef.current = event.target.checked;
              setAutoPlay(event.target.checked);
            }}
          />
          Lecture auto
        </label>
      </div>

      <audio
        ref={audioRef}
        preload="metadata"
        onPlay={() => {
          setPlaying(true);
          setPlaybackError(null);
        }}
        onPause={() => setPlaying(false)}
        onEnded={handleEnded}
        onLoadedMetadata={(event) => {
          const duration = validDuration(event.currentTarget.duration);
          const path = currentPathRef.current;
          if (duration === undefined || !path) return;
          setProbedDurations((current) =>
            current[path] === duration ? current : { ...current, [path]: duration },
          );
        }}
      />
    </div>
  );
}
