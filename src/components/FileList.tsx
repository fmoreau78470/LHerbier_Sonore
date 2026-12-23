import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import type { FileEntry } from '../types';
import UcsSearchPanel from './UcsSearchPanel';

const AUDIO_EXTENSIONS = new Set(['wav', 'flac', 'mp3', 'aiff', 'aif', 'aifc', 'ogg', 'm4a']);

const ROOTS_KEY = 'herbier.roots';
const EXTRA_FILES_KEY = 'herbier.extraFiles';

type PanelMode = 'import' | 'search';

interface PanelModeSelectorProps {
  mode: PanelMode;
  onChange: (mode: PanelMode) => void;
}

/** Sélecteur discret des deux vues exclusives du panneau de gauche. */
function PanelModeSelector({ mode, onChange }: PanelModeSelectorProps) {
  return (
    <div className="flex gap-1 rounded-lg p-0.5" style={{ background: 'var(--bg-input)' }} role="group" aria-label="Vue du panneau de gauche">
      {(
        [
          ['import', 'Import'],
          ['search', 'Recherche UCS'],
        ] as const
      ).map(([key, label]) => (
        <button
          key={key}
          type="button"
          className="flex-1 px-2 py-1 rounded-md text-xs"
          style={{
            background: mode === key ? 'var(--accent-soft)' : 'transparent',
            color: mode === key ? 'var(--accent-strong)' : 'var(--text-faint)',
          }}
          aria-pressed={mode === key}
          onClick={() => onChange(key)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Liste de chaînes mémorisée dans le stockage local (tolérante aux erreurs). */
function loadSavedStrings(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    const value = raw ? JSON.parse(raw) : [];
    return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/** Nom de fichier d'un chemin (séparateurs Windows et POSIX acceptés). */
function baseName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path;
}

/** Dossier contenant le fichier (chemin complet, sans nom de fichier). */
function fileDir(path: string): string {
  const dir = path.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]+$/, '');
  return dir || path;
}

/** Fusion sans doublon (chemin insensible à la casse) et tri par chemin. */
function mergeFiles(lists: FileEntry[][]): FileEntry[] {
  const seen = new Set<string>();
  const out: FileEntry[] = [];
  for (const list of lists) {
    for (const file of list) {
      const key = file.path.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(file);
    }
  }
  out.sort((a, b) => a.path.toLowerCase().localeCompare(b.path.toLowerCase()));
  return out;
}

/** Ajoute des chemins à une liste sans doublon, ordre conservé. */
function mergePaths(current: string[], added: string[]): string[] {
  const next = [...current];
  for (const p of added) {
    if (!next.some((r) => r.toLowerCase() === p.toLowerCase())) next.push(p);
  }
  return next;
}

interface FileListProps {
  /** Racine UCS des Paramètres, utilisée par la vue Recherche UCS. */
  ucsRoot: string;
  selectedPath: string | null;
  /** Sources déjà exportées (marqueur « traité »). */
  processedPaths?: string[];
  /** play : double-clic — charger le fichier et lancer la lecture. */
  onSelect: (file: FileEntry, play?: boolean) => void;
  /** Réinitialise l'indicateur « traité » d'un fichier (clic sur la coche). */
  onUnmarkProcessed?: (path: string) => void;
  /** Réinitialise tous les indicateurs « traité ». */
  onClearProcessed?: () => void;
  /** Enregistre une fonction de rafraîchissement (re-balayage des dossiers). */
  registerRefresh?: (fn: () => void) => void;
  /** Plus aucun fichier visible (tout effacé, dernier dossier retiré…) :
   *  la zone de lecture doit se vider. */
  onListEmpty?: () => void;
  /** « Ouvrir dans l'atelier » depuis la recherche UCS : charger le fichier. */
  onOpenInWorkshop?: (path: string) => void;
}

export default function FileList({
  ucsRoot,
  selectedPath,
  processedPaths,
  onSelect,
  onUnmarkProcessed,
  onClearProcessed,
  registerRefresh,
  onListEmpty,
  onOpenInWorkshop,
}: FileListProps) {
  const [panelMode, setPanelMode] = useState<PanelMode>('import');
  // Dossiers déposés (mémorisés, re-balayés au démarrage) et fichiers audio
  // isolés déposés en direct (mémorisés tels quels).
  const [roots, setRoots] = useState<string[]>(() => loadSavedStrings(ROOTS_KEY));
  const [extraFiles, setExtraFiles] = useState<FileEntry[]>(() =>
    loadSavedStrings(EXTRA_FILES_KEY).map((path) => ({ name: baseName(path), path })),
  );
  /** Résultat du dernier balayage des dossiers mémorisés. */
  const [scanned, setScanned] = useState<FileEntry[]>([]);
  const [scanning, setScanning] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unlistenRef = useRef<(() => void) | null>(null);

  const files = useMemo(() => mergeFiles([scanned, extraFiles]), [scanned, extraFiles]);
  const extraPathSet = useMemo(() => new Set(extraFiles.map((f) => f.path)), [extraFiles]);

  // La liste étant triée par chemin, les groupes de dossiers sont contigus :
  // un nouvel en-tête dès que le dossier parent change.
  const groups = useMemo(() => {
    const out: { dir: string; files: FileEntry[] }[] = [];
    for (const file of files) {
      const dir = fileDir(file.path);
      const last = out[out.length - 1];
      if (last && last.dir.toLowerCase() === dir.toLowerCase()) last.files.push(file);
      else out.push({ dir, files: [file] });
    }
    return out;
  }, [files]);

  const scanRoots = useCallback(async (dirs: string[]) => {
    setScanning(true);
    setError(null);
    try {
      const found = dirs.length > 0 ? await invoke<FileEntry[]>('scan_files', { roots: dirs }) : [];
      setScanned(found);
    } catch (err) {
      setError(`Balayage impossible : ${String(err)}`);
    } finally {
      setScanning(false);
    }
  }, []);

  // Au démarrage, re-balayer les dossiers mémorisés (liste à jour : fichiers
  // apparus, déplacés ou supprimés depuis la session précédente).
  useEffect(() => {
    const saved = loadSavedStrings(ROOTS_KEY);
    if (saved.length > 0) void scanRoots(saved);
  }, [scanRoots]);

  // Dossiers courants accessibles depuis le rappel de rafraîchissement.
  const rootsRef = useRef<string[]>(roots);
  rootsRef.current = roots;

  // Permet à l'application de demander un re-balayage (ex. après un renommage).
  useEffect(() => {
    registerRefresh?.(() => void scanRoots(rootsRef.current));
  }, [registerRefresh, scanRoots]);

  // Plus aucun fichier visible (tout effacé, dernier dossier retiré…) :
  // signale à App de vider la zone de lecture.
  useEffect(() => {
    if (roots.length === 0 && extraFiles.length === 0 && scanned.length === 0) {
      onListEmpty?.();
    }
  }, [roots, extraFiles, scanned, onListEmpty]);

  /** Ajoute des dossiers à la zone (dédupe), mémorise et re-balaye. */
  const addRoots = (dirs: string[]) => {
    const next = mergePaths(roots, dirs);
    setRoots(next);
    localStorage.setItem(ROOTS_KEY, JSON.stringify(next));
    void scanRoots(next);
  };

  /** Retire un dossier mémorisé et re-balaye les restants. */
  const removeRoot = (root: string) => {
    const next = roots.filter((r) => r !== root);
    setRoots(next);
    localStorage.setItem(ROOTS_KEY, JSON.stringify(next));
    void scanRoots(next);
  };

  /** Ajoute des fichiers audio isolés (dépôt direct), mémorisés. */
  const addFiles = (paths: string[]) => {
    const entries: FileEntry[] = paths.map((path) => ({ name: baseName(path), path }));
    const next = mergeFiles([extraFiles, entries]);
    setExtraFiles(next);
    localStorage.setItem(
      EXTRA_FILES_KEY,
      JSON.stringify(next.map((f) => f.path)),
    );
  };

  /** Retire un fichier déposé en direct de la liste (et de la mémorisation). */
  const removeFile = (path: string) => {
    const next = extraFiles.filter((f) => f.path !== path);
    setExtraFiles(next);
    localStorage.setItem(
      EXTRA_FILES_KEY,
      JSON.stringify(next.map((f) => f.path)),
    );
  };

  /** Sélection de dossiers via l'explorateur système (clic sur la zone). */
  const pickRoots = async () => {
    const picked = await openDialog({ directory: true, multiple: true });
    if (!picked) return;
    const dirs = (Array.isArray(picked) ? picked : [picked]).filter(
      (p): p is string => typeof p === 'string',
    );
    if (dirs.length > 0) addRoots(dirs);
  };

  const clearAll = () => {
    setRoots([]);
    setScanned([]);
    setExtraFiles([]);
    localStorage.removeItem(ROOTS_KEY);
    localStorage.removeItem(EXTRA_FILES_KEY);
  };

  // Dépôt n'importe où dans la fenêtre : les dossiers alimentent la zone de
  // balayage, les fichiers audio vont directement dans la liste.
  useEffect(() => {
    let cancelled = false;
    getCurrentWebview()
      .onDragDropEvent(async (event) => {
        if (cancelled) return;
        const payload = event.payload;
        if (payload.type === 'over') setDragOver(true);
        else if (payload.type === 'leave') setDragOver(false);
        else if (payload.type === 'drop') {
          setDragOver(false);
          const dirs: string[] = [];
          const audio: string[] = [];
          for (const p of payload.paths) {
            try {
              if (await invoke<boolean>('is_directory', { path: p })) {
                dirs.push(p);
              } else if (AUDIO_EXTENSIONS.has(p.split('.').pop()?.toLowerCase() ?? '')) {
                audio.push(p);
              }
            } catch {
              // chemin non accessible : ignoré
            }
          }
          if (dirs.length > 0) addRoots(dirs);
          if (audio.length > 0) addFiles(audio);
        }
      })
      .then((unlisten) => {
        if (cancelled) unlisten();
        else unlistenRef.current = unlisten;
      });
    return () => {
      cancelled = true;
      unlistenRef.current?.();
    };
    // Handlers et état courants du rendu (pas de calcul différé).
  });

  const renderFile = (file: FileEntry) => {
    const isSel = file.path === selectedPath;
    const isProcessed = (processedPaths ?? []).some(
      (p) => p.toLowerCase() === file.path.toLowerCase(),
    );
    // Les fichiers déposés en direct (hors dossiers balayés) peuvent être
    // retirés un à un de la liste.
    const removable = extraPathSet.has(file.path);
    // Extension rendue à part, en couleur atténuée, pour la lisibilité.
    const dot = file.name.lastIndexOf('.');
    const base = dot > 0 ? file.name.slice(0, dot) : file.name;
    const ext = dot > 0 ? file.name.slice(dot) : '';
    return (
      <li key={file.path} className="relative flex items-center gap-1">
        {isProcessed && onUnmarkProcessed && (
          <button
            type="button"
            className="absolute left-1 top-1/2 -translate-y-1/2 shrink-0 text-sm leading-none"
            style={{ color: 'var(--accent-strong)' }}
            title="Déjà exporté au moins une fois — cliquer pour réinitialiser"
            onClick={() => onUnmarkProcessed(file.path)}
          >
            ✓
          </button>
        )}
        <button
          className="w-full text-left px-2 py-1 rounded-md text-sm min-w-0"
          style={{
            paddingLeft: 20,
            background: isSel ? 'var(--accent-soft)' : 'transparent',
            color: isSel ? 'var(--accent-strong)' : 'var(--text)',
          }}
          title={`${file.path} — double-clic : lecture`}
          onClick={() => onSelect(file)}
          onDoubleClick={() => onSelect(file, true)}
        >
          <span className="flex items-baseline gap-1.5">
            <span className="block truncate flex-1 min-w-0">
              {base}
              {ext && <span style={{ color: isSel ? undefined : 'var(--text-faint)' }}>{ext}</span>}
            </span>
          </span>
        </button>
        {removable && (
          <button
            type="button"
            className="shrink-0 px-1.5 py-1 rounded-md text-sm"
            style={{ color: 'var(--text-faint)' }}
            title="Retirer ce fichier de la liste"
            onClick={() => removeFile(file.path)}
          >
            ×
          </button>
        )}
      </li>
    );
  };

  return (
    <aside className="flex flex-col gap-3 w-72 shrink-0 p-3 panel">
      <PanelModeSelector mode={panelMode} onChange={setPanelMode} />
      {/* Les deux vues restent montées en permanence : l'onglet inactif est
          masqué (display: none) pour préserver recherche, filtres et résultats. */}
      <div
        className="flex flex-col gap-3 flex-1 min-h-0"
        style={panelMode === 'import' ? undefined : { display: 'none' }}
      >
        <div className="flex items-baseline justify-between">
          <span className="label">Fichiers</span>
          <span className="flex items-baseline gap-2">
            {files.some((f) =>
              (processedPaths ?? []).some((p) => p.toLowerCase() === f.path.toLowerCase()),
            ) &&
              onClearProcessed && (
                <button
                  type="button"
                  className="text-xs px-1.5 py-0.5 rounded-md"
                  style={{ color: 'var(--text-faint)' }}
                  title="Réinitialiser l'indicateur d'archivage de tous les fichiers marqués"
                  onClick={onClearProcessed}
                >
                  Effacer ✓
                </button>
              )}
            {files.length > 0 && (
              <span className="text-xs tabular-nums" style={{ color: 'var(--text-faint)' }}>
                {files.length}
              </span>
            )}
          </span>
        </div>

        <button
          type="button"
          className="px-3 py-3 rounded-lg text-xs leading-relaxed text-center w-full"
          style={{
            border: `1.5px dashed ${dragOver ? 'var(--accent-strong)' : 'var(--border)'}`,
            color: dragOver ? 'var(--accent-strong)' : 'var(--text-faint)',
            transition: 'border-color 0.15s ease, color 0.15s ease',
          }}
          title="Choisir des dossiers à balayer"
          onClick={() => void pickRoots()}
        >
          {dragOver
            ? 'Déposez pour ajouter au balayage'
            : 'Cliquez pour choisir un ou plusieurs dossiers, ou glissez-les ici (WAV, FLAC, MP3, AIFF, OGG, M4A) — tout le contenu est balayé et listé.'}
        </button>

        {scanning && (
          <p className="text-xs" style={{ color: 'var(--text-soft)' }}>
            Balayage des dossiers…
          </p>
        )}
        {error && (
          <p className="text-xs" style={{ color: 'var(--danger)' }}>
            {error}
          </p>
        )}

        {roots.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {roots.map((root) => (
              <span
                key={root}
                className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full text-xs"
                style={{ background: 'var(--bg-elev)', color: 'var(--text-soft)' }}
                title={root}
              >
                <span className="max-w-[10rem] truncate">{baseName(root) || root}</span>
                <button
                  type="button"
                  className="px-1 rounded-full"
                  style={{ color: 'var(--text-faint)' }}
                  title="Retirer ce dossier du balayage"
                  onClick={() => removeRoot(root)}
                >
                  ×
                </button>
              </span>
            ))}
            <button
              type="button"
              className="text-xs px-1.5 py-0.5 rounded-full"
              style={{ color: 'var(--text-faint)' }}
              title="Vider la liste des fichiers"
              onClick={clearAll}
            >
              Tout effacer
            </button>
          </div>
        )}

        <ul className="flex flex-col gap-0.5 flex-1 min-h-0 overflow-y-auto">
          {groups.map((group) => (
            <Fragment key={group.dir.toLowerCase()}>
              <li
                className="sticky top-0 z-10 flex items-baseline gap-2 px-2 pt-1.5 pb-1 text-xs truncate"
                style={{
                  background: 'var(--bg-elev)',
                  color: 'var(--text-soft)',
                  borderBottom: '1px solid var(--border)',
                }}
                title={group.dir}
              >
                <span className="truncate">{baseName(group.dir) || group.dir}</span>
                <span className="tabular-nums" style={{ color: 'var(--text-faint)' }}>
                  {group.files.length}
                </span>
              </li>
              {group.files.map(renderFile)}
            </Fragment>
          ))}
          {!scanning && files.length === 0 && roots.length > 0 && (
            <li className="px-2 py-1 text-xs" style={{ color: 'var(--text-faint)' }}>
              Aucun fichier audio trouvé dans les dossiers déposés.
            </li>
          )}
        </ul>
      </div>

      <div
        className="flex flex-col gap-3 flex-1 min-h-0"
        style={panelMode === 'search' ? undefined : { display: 'none' }}
      >
        <UcsSearchPanel
          ucsRoot={ucsRoot}
          active={panelMode === 'search'}
          onOpenInWorkshop={(path) => {
            setPanelMode('import');
            onOpenInWorkshop?.(path);
          }}
        />
      </div>
    </aside>
  );
}
