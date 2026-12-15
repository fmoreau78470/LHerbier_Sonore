import { useEffect, useMemo, useRef, useState } from 'react';

const MAX_SUGGESTIONS = 8;
const HISTORY_PREFIX = 'herbier_history_';

/** Historique d'un champ : valeur -> nombre d'usages + date du dernier usage. */
interface HistoryEntry {
  count: number;
  lastUsed: number;
}
type History = Record<string, HistoryEntry>;

function loadHistory(storageKey: string): History {
  try {
    const raw = localStorage.getItem(HISTORY_PREFIX + storageKey);
    const parsed = raw ? (JSON.parse(raw) as History) : {};
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function saveHistory(storageKey: string, history: History) {
  try {
    localStorage.setItem(HISTORY_PREFIX + storageKey, JSON.stringify(history));
  } catch {
    // Stockage indisponible : l'historique restera valable pour la session.
  }
}

/** Mémorise une valeur dans l'historique du champ (sans doublon). */
export function rememberHistory(storageKey: string, value: string) {
  const v = value.trim();
  if (!v) return;
  const history = loadHistory(storageKey);
  const previous = history[v] ?? { count: 0, lastUsed: 0 };
  history[v] = { count: previous.count + 1, lastUsed: Date.now() };
  saveHistory(storageKey, history);
}

function removeFromHistory(storageKey: string, value: string) {
  const history = loadHistory(storageKey);
  delete history[value];
  saveHistory(storageKey, history);
}

/** Valeurs de l'historique : les plus récentes d'abord, puis les plus fréquentes. */
function historyValues(history: History): string[] {
  return Object.entries(history)
    .sort(([, a], [, b]) => b.lastUsed - a.lastUsed || b.count - a.count)
    .slice(0, MAX_SUGGESTIONS)
    .map(([value]) => value);
}

/** Recherche insensible aux accents et à la casse. */
function matches(value: string, query: string): boolean {
  const fold = (s: string) =>
    s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return fold(value).includes(fold(query));
}

export interface AutocompleteInputProps {
  /** Clé d'historique dans localStorage (herbier_history_<clé>). */
  storageKey: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Suggestions fixes, toujours proposées (ex. perspectives UCS). */
  suggestions?: string[];
  maxLength?: number;
  inputClassName?: string;
}

/**
 * Champ de saisie avec autocomplétion sur l'historique utilisateur : liste
 * déroulante au focus (valeurs récentes/fréquentes), filtrage pendant la
 * saisie (sans accents ni casse), navigation clavier (flèches, Entrée,
 * Échap) et bouton de suppression par suggestion.
 */
export default function AutocompleteInput({
  storageKey,
  label,
  value,
  onChange,
  placeholder,
  suggestions,
  maxLength,
  inputClassName,
}: AutocompleteInputProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [historyVersion, setHistoryVersion] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const history = useMemo(
    () => historyValues(loadHistory(storageKey)),
    // Rechargé à chaque ouverture : les exports mémorisent hors du composant.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [storageKey, historyVersion, open],
  );

  const items = useMemo(() => {
    const all = [...history];
    for (const suggestion of suggestions ?? []) {
      if (!all.some((v) => v.toLowerCase() === suggestion.toLowerCase())) {
        all.push(suggestion);
      }
    }
    const filtered = value.trim() ? all.filter((v) => matches(v, value)) : all;
    return filtered.slice(0, MAX_SUGGESTIONS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history, suggestions, value]);

  // Fermeture au clic extérieur.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const select = (item: string) => {
    onChange(item);
    setOpen(false);
    setActive(-1);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open || items.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, items.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, -1));
    } else if (e.key === 'Enter') {
      if (active >= 0 && active < items.length) {
        e.preventDefault();
        select(items[active]);
      }
    } else if (e.key === 'Escape') {
      setOpen(false);
      setActive(-1);
    }
  };

  const removeSuggestion = (item: string) => {
    removeFromHistory(storageKey, item);
    setHistoryVersion((n) => n + 1);
  };

  return (
    <div ref={containerRef} className="relative">
      <span className="label">{label}</span>
      <input
        className={inputClassName ?? 'input'}
        placeholder={placeholder}
        maxLength={maxLength}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => {
          setOpen(true);
          setActive(-1);
        }}
        onKeyDown={onKeyDown}
        autoComplete="off"
      />
      {open && items.length > 0 && (
        <ul
          className="absolute left-0 right-0 z-20 mt-0.5 rounded border overflow-hidden"
          style={{
            background: 'var(--bg-elev)',
            borderColor: 'var(--border)',
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.25)',
          }}
        >
          {items.map((item, index) => (
            <li key={item}>
              <div
                className="group flex items-center text-xs cursor-pointer"
                style={{
                  background:
                    index === active ? 'var(--accent-soft)' : 'transparent',
                }}
                onMouseEnter={() => setActive(index)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => select(item)}
              >
                <span className="flex-1 px-2 py-1 truncate">{item}</span>
                <button
                  type="button"
                  title="Supprimer de l'historique"
                  className="opacity-0 group-hover:opacity-100 px-1.5 py-1 shrink-0"
                  style={{ color: 'var(--text-faint)' }}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    removeSuggestion(item);
                  }}
                >
                  ×
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
