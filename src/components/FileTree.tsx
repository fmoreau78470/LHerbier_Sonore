import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { DirListing, FileEntry, FolderEntry } from '../types';

interface FileTreeProps {
  selectedPath: string | null;
  /** Dossier à déplier (ex. dossier déposé dans la fenêtre). */
  revealPath: string | null;
  onSelect: (file: FileEntry) => void;
}

const ROOT_KEY = '@fs-root';
const LAST_DIR_KEY = 'herbier.lastDir';

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 10 10"
      aria-hidden
      style={{
        flexShrink: 0,
        transform: open ? 'rotate(90deg)' : 'none',
        transition: 'transform 0.15s ease',
      }}
    >
      <path
        d="M3 1.5 L7 5 L3 8.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const rowStyle = (depth: number): React.CSSProperties => ({
  paddingLeft: depth * 12 + 6,
});

/**
 * Chaîne des dossiers ancêtres d'un chemin, de la racine (lecteur) jusqu'au
 * parent (ou jusqu'au chemin lui-même si includeSelf).
 */
function getAncestors(path: string, includeSelf: boolean): string[] {
  const out: string[] = [];
  const driveMatch = path.match(/^([A-Za-z]:)([\\/].*)?$/);
  if (driveMatch) {
    let current = driveMatch[1] + '\\';
    out.push(current);
    const parts = (driveMatch[2] ?? '').split(/[\\/]/).filter(Boolean);
    if (!includeSelf) parts.pop();
    for (const part of parts) {
      current = current + part + '\\';
      out.push(current);
    }
  } else if (path.startsWith('/')) {
    const parts = path.split('/').filter(Boolean);
    if (!includeSelf) parts.pop();
    let current = '';
    for (const part of parts) {
      current += '/' + part;
      out.push(current);
    }
  }
  return out;
}

export default function FileTree({ selectedPath, revealPath, onSelect }: FileTreeProps) {
  const [drives, setDrives] = useState<FolderEntry[]>([]);
  const [listings, setListings] = useState<Record<string, DirListing>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([ROOT_KEY]));
  const [error, setError] = useState<string | null>(null);
  const listingsRef = useRef<Record<string, DirListing>>({});

  const fetchListing = useCallback(async (dir: string): Promise<boolean> => {
    if (listingsRef.current[dir]) return true;
    try {
      const listing = await invoke<DirListing>('list_dir', { dir });
      listingsRef.current = { ...listingsRef.current, [dir]: listing };
      setListings(listingsRef.current);
      return true;
    } catch (err) {
      setError(`Dossier illisible (${dir}) : ${String(err)}`);
      // Marquer comme vide pour ne pas re-tenter en boucle.
      listingsRef.current = { ...listingsRef.current, [dir]: { folders: [], files: [] } };
      setListings(listingsRef.current);
      return false;
    }
  }, []);

  useEffect(() => {
    void invoke<FolderEntry[]>('list_drives')
      .then(setDrives)
      .catch((err) => setError(`Lecteurs illisibles : ${String(err)}`));
  }, []);

  // Le dossier peaks est créé en tâche de fond par le lecteur après la
  // première analyse : sur événement, le listing du dossier concerné est
  // invalidé et rechargé (l'arborescence reflète le nouveau sous-dossier).
  useEffect(() => {
    const onRefresh = (e: Event) => {
      const dir = (e as CustomEvent<string>).detail;
      if (!dir || !listingsRef.current[dir]) return;
      delete listingsRef.current[dir];
      void fetchListing(dir);
    };
    window.addEventListener('herbier:refresh-dir', onRefresh);
    return () => window.removeEventListener('herbier:refresh-dir', onRefresh);
  }, [fetchListing]);

  const reveal = useCallback(
    async (target: string, includeSelf: boolean) => {
      const chain = getAncestors(target, includeSelf);
      if (chain.length === 0) return;
      for (const dir of chain) {
        const ok = await fetchListing(dir);
        if (!ok) {
          // Dossier disparu (disque retiré…) : on oublie la mémorisation.
          localStorage.removeItem(LAST_DIR_KEY);
          return;
        }
      }
      setExpanded((prev) => {
        const next = new Set(prev);
        for (const dir of chain) next.add(dir);
        return next;
      });
      localStorage.setItem(LAST_DIR_KEY, chain[chain.length - 1]);
    },
    [fetchListing],
  );

  // Au démarrage, rouvrir le dernier dossier exploré.
  useEffect(() => {
    const saved = localStorage.getItem(LAST_DIR_KEY);
    if (saved) void reveal(saved, true);
  }, [reveal]);

  // Déplier la chaîne jusqu'au fichier sélectionné (ex. sélection par dépôt).
  useEffect(() => {
    if (selectedPath) void reveal(selectedPath, false);
  }, [selectedPath, reveal]);

  // Déplier aussi le dossier lui-même quand on dépose un dossier.
  useEffect(() => {
    if (revealPath) void reveal(revealPath, true);
  }, [revealPath, reveal]);

  const toggleFolder = (path: string) => {
    // État courant du rendu (le updater de setState est évalué de façon
    // différée : il ne faut pas y calculer `opening`, sinon la mémorisation
    // devient aléatoire selon le batching React).
    const opening = !expanded.has(path);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (opening) next.add(path);
      else next.delete(path);
      return next;
    });
    if (path !== ROOT_KEY) {
      if (opening) localStorage.setItem(LAST_DIR_KEY, path);
      void fetchListing(path);
    }
  };

  const renderFile = (file: FileEntry, depth: number) => {
    const isSel = file.path === selectedPath;
    // Extension rendue à part, en couleur atténuée, pour la lisibilité.
    const dot = file.name.lastIndexOf('.');
    const base = dot > 0 ? file.name.slice(0, dot) : file.name;
    const ext = dot > 0 ? file.name.slice(dot) : '';
    return (
      <li key={file.path}>
        <button
          className="w-full text-left px-2 py-1 rounded-md truncate text-sm"
          style={{
            ...rowStyle(depth),
            background: isSel ? 'var(--accent-soft)' : 'transparent',
            color: isSel ? 'var(--accent-strong)' : 'var(--text)',
          }}
          title={file.path}
          onClick={() => onSelect(file)}
        >
          {base}
          {ext && <span style={{ color: isSel ? undefined : 'var(--text-faint)' }}>{ext}</span>}
        </button>
      </li>
    );
  };

  const renderFolder = (name: string, path: string, depth: number) => {
    const open = expanded.has(path);
    const listing = listings[path];
    const isEmpty = listing && listing.folders.length === 0 && listing.files.length === 0;
    return (
      <li key={path}>
        <button
          className="w-full flex items-center gap-1.5 text-left px-2 py-1 rounded-md truncate text-sm"
          style={{ ...rowStyle(depth), color: 'var(--text-soft)' }}
          title={path}
          onClick={() => toggleFolder(path)}
        >
          <Chevron open={open} />
          <span className="truncate">{name}</span>
        </button>
        {open && listing && (
          <ul className="flex flex-col gap-0.5">
            {listing.folders.map((f) => renderFolder(f.name, f.path, depth + 1))}
            {listing.files.map((file) => renderFile(file, depth + 1))}
            {isEmpty && (
              <li
                className="px-2 py-1 text-xs"
                style={{ ...rowStyle(depth + 1), color: 'var(--text-faint)' }}
              >
                Dossier vide
              </li>
            )}
          </ul>
        )}
        {open && !listing && (
          <p
            className="px-2 py-1 text-xs"
            style={{ ...rowStyle(depth + 1), color: 'var(--text-faint)' }}
          >
            Chargement…
          </p>
        )}
      </li>
    );
  };

  return (
    <div>
      {error && (
        <p className="mb-2 text-xs" style={{ color: 'var(--danger)' }}>
          {error}
        </p>
      )}
      <ul className="flex flex-col gap-0.5">
        <li>
          <button
            className="w-full flex items-center gap-1.5 text-left px-2 py-1 rounded-md truncate text-sm"
            style={{ ...rowStyle(0), color: 'var(--text-soft)' }}
            onClick={() => toggleFolder(ROOT_KEY)}
          >
            <Chevron open={expanded.has(ROOT_KEY)} />
            <span className="truncate">Poste de travail</span>
          </button>
        </li>
        {expanded.has(ROOT_KEY) && (
          <ul className="flex flex-col gap-0.5">
            {drives.map((d) => renderFolder(d.name, d.path, 1))}
            {drives.length === 0 && (
              <li className="px-2 py-1 text-xs" style={{ ...rowStyle(1), color: 'var(--text-faint)' }}>
                Aucun lecteur détecté
              </li>
            )}
          </ul>
        )}
      </ul>
    </div>
  );
}
