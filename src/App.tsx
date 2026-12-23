import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import Header from './components/Header';
import FileList from './components/FileList';
import WaveformPlayer, { type RegionSelection } from './components/WaveformPlayer';
import CatalogPanel from './components/CatalogPanel';
import SettingsModal from './components/SettingsModal';
import HelpModal from './components/HelpModal';
import type { AudioLevels, AudioMetadata, FileEntry, OutputFormat } from './types';
import { formatDuration } from './utils/ucsHelpers';

type Theme = 'dark' | 'light';

const AIFF_EXTENSIONS = new Set(['aiff', 'aif', 'aifc']);

/** Panneau de gauche redimensionnable (poignée entre la liste et le lecteur). */
const LEFT_PANEL_MIN = 240;
const LEFT_PANEL_DEFAULT = 288; // w-72
const LEFT_PANEL_MAX = 520;
const LEFT_PANEL_STORAGE_KEY = 'herbier.leftPanelWidth';

/** Largeur maximale actuelle : plafonnée à 520 px et 45 % de la fenêtre. */
function leftPanelMax(): number {
  return Math.max(LEFT_PANEL_MIN, Math.min(LEFT_PANEL_MAX, window.innerWidth * 0.45));
}

/** Largeur mémorisée, bornée entre le minimum et le maximum currents. */
function loadLeftPanelWidth(): number {
  const stored = Number(localStorage.getItem(LEFT_PANEL_STORAGE_KEY));
  const value = Number.isFinite(stored) && stored > 0 ? stored : LEFT_PANEL_DEFAULT;
  return Math.min(Math.max(value, LEFT_PANEL_MIN), leftPanelMax());
}

export default function App() {
  const [theme, setTheme] = useState<Theme>(
    () => (localStorage.getItem('herbier.theme') as Theme) ?? 'dark',
  );
  const [audioPath, setAudioPath] = useState<string | null>(null);
  const [sourcePath, setSourcePath] = useState<string | null>(null);
  const [metadata, setMetadata] = useState<AudioMetadata | null>(null);
  const [levels, setLevels] = useState<AudioLevels | null>(null);
  const [region, setRegion] = useState<RegionSelection | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Racine de la bibliothèque UCS (Paramètres), partagée au panneau d'export. */
  const [ucsRoot, setUcsRoot] = useState(() => localStorage.getItem('herbier.ucsRoot') ?? '');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  /** Format de sortie (Paramètres) ; partagé au panneau pour l'extension du nom final. */
  const [outputFormat, setOutputFormat] = useState<OutputFormat>(
    () => (localStorage.getItem('herbier.outputFormat') as OutputFormat) || 'source',
  );
  // Les préréglages d'export (menu du bouton « Exporter l'extrait ») écrivent
  // directement `herbier.outputFormat` : resynchronisation sur l'événement
  // `herbier:settings` pour que l'aperçu du nom final suive immédiatement.
  useEffect(() => {
    const sync = () =>
      setOutputFormat(
        (localStorage.getItem('herbier.outputFormat') as OutputFormat | null) || 'source',
      );
    window.addEventListener('herbier:settings', sync);
    return () => window.removeEventListener('herbier:settings', sync);
  }, []);
  /** Sources déjà exportées au moins une fois (marqueur « traité » de la liste). */
  const [processedFiles, setProcessedFiles] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('herbier.processed');
      const value = raw ? JSON.parse(raw) : [];
      return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
    } catch {
      return [];
    }
  });
  /** Remontage du lecteur pour reconstruire le graphe audio (son muet). */
  const [playerEpoch, setPlayerEpoch] = useState(0);
  /** Position et état de lecture à restaurer après un remontage. */
  const [resumePlayback, setResumePlayback] = useState<{ time: number; play: boolean; repair?: boolean } | null>(null);
  const playPauseRef = useRef<(() => void) | null>(null);

  // Rafraîchissement de la liste de fichiers (ex. après un renommage).
  const refreshRef = useRef<(() => void) | null>(null);
  /** Action « lecture seule » du lecteur (double-clic dans la liste). */
  const playRef = useRef<(() => void) | null>(null);
  /** Tentatives de réparation du graphe audio déjà effectuées. */
  const recoveryCountRef = useRef(0);

  /** Largeur du panneau de gauche (persistée dans localStorage). */
  const [leftPanelWidth, setLeftPanelWidth] = useState(loadLeftPanelWidth);
  /** Glisser en cours : position de départ et largeur d'origine. */
  const leftPanelDrag = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('herbier.theme', theme);
  }, [theme]);

  const loadFile = useCallback(async (path: string, play = false) => {
    setLoadError(null);
    setRegion(null);
    setMetadata(null);
    setLevels(null);
    setResumePlayback(play ? { time: 0, play: true } : null);
    recoveryCountRef.current = 0;
    const ext = path.split('.').pop()?.toLowerCase() ?? '';
    // Mesure des niveaux en tâche de fond : ne bloque jamais l'écoute.
    void invoke<AudioLevels>('measure_levels', { path })
      .then(setLevels)
      .catch(() => setLevels(null));
    if (AIFF_EXTENSIONS.has(ext)) {
      // Le navigateur ne décode pas l'AIFF : la lecture doit attendre la
      // conversion FFmpeg ; sonde et conversion partent en parallèle.
      try {
        const [meta, preview] = await Promise.all([
          invoke<AudioMetadata>('probe_audio', { path }),
          invoke<{ playablePath: string }>('prepare_preview', { path }),
        ]);
        setMetadata(meta);
        setSourcePath(path);
        setAudioPath(preview.playablePath);
      } catch (err) {
        setLoadError(`Impossible de charger ce fichier : ${String(err)}`);
        setAudioPath(null);
      }
      return;
    }
    // Autres formats : le lecteur se monte tout de suite (le cache de pics
    // évite le décodage quand il existe) ; la sonde ffprobe ne sert qu'au
    // panneau de métadonnées, elle ne doit pas retarder l'affichage.
    setSourcePath(path);
    setAudioPath(path);
    void invoke<AudioMetadata>('probe_audio', { path })
      .then(setMetadata)
      .catch(() => {
        setLoadError(`Impossible de charger ce fichier : ${path}`);
        setAudioPath(null);
      });
  }, []);

  /** Liste de fichiers vide : la zone de lecture se vide (aucun montage résiduel). */
  const clearPlayback = useCallback(() => {
    setAudioPath(null);
    setSourcePath(null);
    setMetadata(null);
    setLevels(null);
    setRegion(null);
    setLoadError(null);
    setResumePlayback(null);
  }, []);

  /**
   * Le graphe WebAudio ne rend plus alors que la lecture avance
   * (périphérique de sortie disparu, contexte muet…) : le seul remède fiable
   * est de reconstruire lecteur et graphe ; la lecture reprend où elle en était.
   */
  const onGraphDead = useCallback((time: number) => {
    if (recoveryCountRef.current >= 3) {
      // Trois remontages sans succès : le problème ne vient pas du graphe
      // (périphérique de sortie bloqué côté système). On s'arrête pour ne pas
      // clignoter en boucle ; le compteur est remis à zéro au prochain fichier.
      console.warn(
        'Réparation audio impossible après 3 tentatives : vérifiez le périphérique de sortie ou redémarrez l’application.',
      );
      return;
    }
    recoveryCountRef.current += 1;
    setResumePlayback({ time, play: true, repair: true });
    setPlayerEpoch((e) => e + 1);
  }, []);

  const onSelectFile = useCallback(
    (file: FileEntry, play?: boolean) => {
      if (play && metadata?.filePath === file.path) {
        // Déjà chargé : lecture seule (sans recharger, sans bascule pause).
        playRef.current?.();
        return;
      }
      void loadFile(file.path, play === true);
    },
    [loadFile, metadata],
  );

  /** « Ouvrir dans l'atelier » depuis la recherche UCS : charger le fichier. */
  const handleOpenInWorkshop = useCallback(
    (path: string) => {
      void loadFile(path);
    },
    [loadFile],
  );

  const registerPlayPause = useCallback((fn: (() => void) | null) => {
    playPauseRef.current = fn;
  }, []);
  const registerPlay = useCallback((fn: (() => void) | null) => {
    playRef.current = fn;
  }, []);

  const markProcessed = useCallback((path: string) => {
    setProcessedFiles((prev) => {
      if (prev.some((p) => p.toLowerCase() === path.toLowerCase())) return prev;
      const next = [...prev, path];
      try {
        localStorage.setItem('herbier.processed', JSON.stringify(next));
      } catch {
        // Stockage indisponible : le marqueur restera valable pour la session.
      }
      return next;
    });
  }, []);

  /** Réinitialise l'indicateur « traité » d'un fichier. */
  const unmarkProcessed = useCallback((path: string) => {
    setProcessedFiles((prev) => {
      const next = prev.filter((p) => p.toLowerCase() !== path.toLowerCase());
      if (next.length === prev.length) return prev;
      try {
        localStorage.setItem('herbier.processed', JSON.stringify(next));
      } catch {
        // Stockage indisponible : la réinitialisation restera valable pour la session.
      }
      return next;
    });
  }, []);

  /** Réinitialise tous les indicateurs « traité ». */
  const clearProcessed = useCallback(() => {
    setProcessedFiles([]);
    try {
      localStorage.removeItem('herbier.processed');
    } catch {
      // Stockage indisponible : la réinitialisation restera valable pour la session.
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const el = document.activeElement as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) {
        return; // Ne pas déclencher Lecture/Pause pendant la saisie (mots clés, etc.)
      }
      if (document.querySelector('[data-modal-open]')) return; // modale ouverte (Paramètres…)
      e.preventDefault();
      playPauseRef.current?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const onLeftPanelPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    leftPanelDrag.current = { startX: e.clientX, startWidth: leftPanelWidth };
    // Pas de sélection de texte ni de curseur parasite pendant le glisser.
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
  };

  const onLeftPanelPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = leftPanelDrag.current;
    if (!drag) return;
    const next = drag.startWidth + e.clientX - drag.startX;
    setLeftPanelWidth(Math.min(Math.max(next, LEFT_PANEL_MIN), leftPanelMax()));
  };

  const endLeftPanelDrag = (e: ReactPointerEvent<HTMLDivElement>, persist: boolean) => {
    const drag = leftPanelDrag.current;
    if (!drag) return;
    leftPanelDrag.current = null;
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    const next = Math.min(
      Math.max(drag.startWidth + e.clientX - drag.startX, LEFT_PANEL_MIN),
      leftPanelMax(),
    );
    setLeftPanelWidth(next);
    if (persist) {
      try {
        localStorage.setItem(LEFT_PANEL_STORAGE_KEY, String(next));
      } catch {
        // Stockage indisponible : la largeur restera valable pour la session.
      }
    }
  };

  return (
    <div className="flex flex-col h-full">
      <Header
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenHelp={() => setHelpOpen(true)}
      />
      <div className="flex flex-1 min-h-0 gap-3 p-3">
        <div className="shrink-0 [&>aside]:w-full" style={{ width: leftPanelWidth }}>
          <FileList
            ucsRoot={ucsRoot}
            selectedPath={metadata?.filePath ?? null}
            processedPaths={processedFiles}
            onSelect={onSelectFile}
            onUnmarkProcessed={unmarkProcessed}
            onClearProcessed={clearProcessed}
            onListEmpty={clearPlayback}
            onOpenInWorkshop={handleOpenInWorkshop}
            registerRefresh={(fn) => {
              refreshRef.current = fn;
            }}
          />
        </div>
        {/* Poignée verticale discrète : redimensionnement horizontal du panneau
            de gauche (glisser-déposer, borné, largeur persistée). */}
        <div
          className="shrink-0 w-[5px] cursor-col-resize flex justify-center"
          style={{ touchAction: 'none' }}
          role="separator"
          aria-orientation="vertical"
          aria-label="Redimensionner le panneau de gauche"
          title="Glisser pour redimensionner le panneau de gauche"
          onPointerDown={onLeftPanelPointerDown}
          onPointerMove={onLeftPanelPointerMove}
          onPointerUp={(e) => endLeftPanelDrag(e, true)}
          onPointerCancel={(e) => endLeftPanelDrag(e, false)}
        >
          <div className="w-px" style={{ background: 'var(--border)' }} />
        </div>
        <main className="flex-1 min-w-0 flex flex-col gap-3">
          {metadata && (
            <div className="px-4 py-2 panel text-sm flex flex-col gap-1">
              <div className="flex items-baseline gap-3 flex-wrap">
                <span className="font-medium">{metadata.fileName}</span>
                {loadError && (
                  <span className="ml-auto" style={{ color: 'var(--danger)' }}>
                    {loadError}
                  </span>
                )}
              </div>
              <dl className="text-xs flex flex-wrap gap-x-5 gap-y-1 m-0">
                <div className="flex gap-1.5">
                  <dt style={{ color: 'var(--text-faint)' }}>Durée</dt>
                  <dd className="tabular-nums">{formatDuration(metadata.durationSec)}</dd>
                </div>
                <div className="flex gap-1.5">
                  <dt style={{ color: 'var(--text-faint)' }}>Échantillonnage</dt>
                  <dd className="tabular-nums">{(metadata.sampleRate / 1000).toFixed(1)} kHz</dd>
                </div>
                <div className="flex gap-1.5">
                  <dt style={{ color: 'var(--text-faint)' }}>Profondeur</dt>
                  <dd className="tabular-nums">
                    {metadata.bitsPerSample > 0 ? `${metadata.bitsPerSample} bits` : '—'}
                  </dd>
                </div>
                <div className="flex gap-1.5">
                  <dt style={{ color: 'var(--text-faint)' }}>Canaux</dt>
                  <dd>
                    {metadata.channels === 1
                      ? 'Mono'
                      : metadata.channels === 2
                        ? 'Stéréo'
                        : metadata.channels}
                  </dd>
                </div>
                <div className="flex gap-1.5">
                  <dt style={{ color: 'var(--text-faint)' }}>Format</dt>
                  <dd className="uppercase">{metadata.format}</dd>
                </div>
              </dl>
            </div>
          )}
          {!metadata && loadError && (
            <div className="px-4 py-2 panel text-sm" style={{ color: 'var(--danger)' }}>
              {loadError}
            </div>
          )}
          {audioPath ? (
            <WaveformPlayer
              key={`${audioPath}#${playerEpoch}`}
              audioPath={audioPath}
              sourcePath={sourcePath}
              initialTime={resumePlayback?.time ?? 0}
              autoPlay={resumePlayback?.play ?? false}
              repairContext={resumePlayback?.repair ?? false}
              onGraphDead={onGraphDead}
              loopRegion
              theme={theme}
              levels={levels}
              onRegionChange={setRegion}
              registerPlayPause={registerPlayPause}
              registerPlay={registerPlay}
            />
          ) : (
            <div
              className="flex-1 flex items-center justify-center panel"
              style={{ color: 'var(--text-faint)' }}
            >
              Ouvrez un dossier ou déposez un enregistrement pour commencer.
            </div>
          )}
        </main>
        {/* Colonne de droite : rack de sortie replié (porté par WaveformPlayer)
            au-dessus du panneau de catalogage */}
        <div className="shrink-0 flex flex-col gap-3 min-h-0 [&>aside]:flex-1">
          <div id="rack-host" />
          <CatalogPanel
            exportPath={sourcePath ?? audioPath}
            durationSec={metadata?.durationSec ?? null}
            region={region}
            outputFormat={outputFormat}
            ucsRoot={ucsRoot}
            onProcessed={markProcessed}
            onRenamed={(newPath) => {
              refreshRef.current?.();
              void loadFile(newPath);
            }}
          />
        </div>
      </div>
      {settingsOpen && (
        <SettingsModal
          ucsRoot={ucsRoot}
          onChangeUcsRoot={(root) => {
            setUcsRoot(root);
            try {
              localStorage.setItem('herbier.ucsRoot', root);
            } catch {
              // Stockage indisponible : la racine restera valable pour la session.
            }
          }}
          outputFormat={outputFormat}
          onChangeOutputFormat={(format) => {
            setOutputFormat(format);
            localStorage.setItem('herbier.outputFormat', format);
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {helpOpen && <HelpModal onClose={() => setHelpOpen(false)} />}
    </div>
  );
}
