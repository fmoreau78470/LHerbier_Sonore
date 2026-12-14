import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import Header from './components/Header';
import FileList from './components/FileList';
import WaveformPlayer, { type RegionSelection } from './components/WaveformPlayer';
import CatalogPanel from './components/CatalogPanel';
import type { AudioLevels, AudioMetadata, FileEntry } from './types';

type Theme = 'dark' | 'light';

const AIFF_EXTENSIONS = new Set(['aiff', 'aif', 'aifc']);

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
  /** Remontage du lecteur pour reconstruire le graphe audio (son muet). */
  const [playerEpoch, setPlayerEpoch] = useState(0);
  /** Position et état de lecture à restaurer après un remontage. */
  const [resumePlayback, setResumePlayback] = useState<{ time: number; play: boolean } | null>(null);
  const playPauseRef = useRef<(() => void) | null>(null);
  /** Tentatives de réparation du graphe audio déjà effectuées. */
  const recoveryCountRef = useRef(0);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('herbier.theme', theme);
  }, [theme]);

  const loadFile = useCallback(async (path: string) => {
    setLoadError(null);
    setRegion(null);
    setMetadata(null);
    setLevels(null);
    setResumePlayback(null);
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
    setResumePlayback({ time, play: true });
    setPlayerEpoch((e) => e + 1);
  }, []);

  const onSelectFile = useCallback((file: FileEntry) => void loadFile(file.path), [loadFile]);
  const onFilesDropped = useCallback(
    (paths: string[]) => {
      const first = paths[0];
      if (first) void loadFile(first);
    },
    [loadFile],
  );

  const registerPlayPause = useCallback((fn: (() => void) | null) => {
    playPauseRef.current = fn;
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const el = document.activeElement as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) {
        return; // Ne pas déclencher Lecture/Pause pendant la saisie (mots clés, etc.)
      }
      e.preventDefault();
      playPauseRef.current?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className="flex flex-col h-full">
      <Header
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
      />
      <div className="flex flex-1 min-h-0 gap-3 p-3">
        <FileList
          selectedPath={metadata?.filePath ?? null}
          metadata={metadata}
          onSelect={onSelectFile}
          onFilesDropped={onFilesDropped}
        />
        <main className="flex-1 min-w-0 flex flex-col gap-3">
          {metadata && (
            <div className="px-4 py-2 panel text-sm">
              <span className="font-medium">{metadata.fileName}</span>
              {loadError && (
                <span className="ml-3" style={{ color: 'var(--danger)' }}>
                  {loadError}
                </span>
              )}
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
              onGraphDead={onGraphDead}
              loopRegion
              theme={theme}
              levels={levels}
              onRegionChange={setRegion}
              registerPlayPause={registerPlayPause}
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
        <CatalogPanel audioPath={audioPath} region={region} />
      </div>
    </div>
  );
}
