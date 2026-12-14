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
  const [metadata, setMetadata] = useState<AudioMetadata | null>(null);
  const [levels, setLevels] = useState<AudioLevels | null>(null);
  const [region, setRegion] = useState<RegionSelection | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const playPauseRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('herbier.theme', theme);
  }, [theme]);

  const loadFile = useCallback(async (path: string) => {
    setLoadError(null);
    setRegion(null);
    setMetadata(null);
    setLevels(null);
    try {
      const meta = await invoke<AudioMetadata>('probe_audio', { path });
      setMetadata(meta);
      // Mesure des niveaux en tâche de fond : ne bloque pas l'écoute.
      void invoke<AudioLevels>('measure_levels', { path })
        .then(setLevels)
        .catch(() => setLevels(null));
      const ext = path.split('.').pop()?.toLowerCase() ?? '';
      if (AIFF_EXTENSIONS.has(ext)) {
        // Le navigateur ne décode pas l'AIFF : extraction d'un WAV temporaire via FFmpeg.
        const preview = await invoke<{ playablePath: string }>('prepare_preview', { path });
        setAudioPath(preview.playablePath);
      } else {
        setAudioPath(path);
      }
    } catch (err) {
      setLoadError(`Impossible de charger ce fichier : ${String(err)}`);
      setAudioPath(null);
    }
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
          {audioPath ? (
            <WaveformPlayer
              key={audioPath}
              audioPath={audioPath}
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
