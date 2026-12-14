import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import FileTree from './FileTree';
import type { AudioMetadata, FileEntry } from '../types';
import { formatDuration } from '../utils/ucsHelpers';

const AUDIO_EXTENSIONS = new Set(['wav', 'flac', 'mp3', 'aiff', 'aif', 'aifc', 'ogg', 'm4a']);

interface FileListProps {
  selectedPath: string | null;
  metadata: AudioMetadata | null;
  onSelect: (file: FileEntry) => void;
  onFilesDropped: (paths: string[]) => void;
}

export default function FileList({ selectedPath, metadata, onSelect, onFilesDropped }: FileListProps) {
  const [revealPath, setRevealPath] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const unlistenRef = useRef<(() => void) | null>(null);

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
          if (dirs.length > 0) setRevealPath(dirs[0]);
          if (audio.length > 0) onFilesDropped(audio);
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
  }, [onFilesDropped]);

  return (
    <aside
      className="flex flex-col gap-3 w-72 shrink-0 p-3 overflow-y-auto panel"
      style={dragOver ? { borderColor: 'var(--accent)' } : undefined}
    >
      <div>
        <span className="label">Arborescence</span>
        <p className="mb-2 text-xs leading-relaxed" style={{ color: 'var(--text-faint)' }}>
          Parcourez vos disques, ou glissez-déposez un dossier ou des fichiers audio (WAV, FLAC,
          MP3, AIFF) n’importe où dans cette fenêtre.
        </p>
      </div>

      <FileTree
        selectedPath={selectedPath}
        revealPath={revealPath}
        onSelect={onSelect}
      />

      {metadata && (
        <div className="mt-auto pt-3" style={{ borderTop: '1px solid var(--border)' }}>
          <span className="label">Métadonnées techniques</span>
          <dl className="text-xs grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt style={{ color: 'var(--text-faint)' }}>Durée</dt>
            <dd>{formatDuration(metadata.durationSec)}</dd>
            <dt style={{ color: 'var(--text-faint)' }}>Échantillonnage</dt>
            <dd>{(metadata.sampleRate / 1000).toFixed(1)} kHz</dd>
            <dt style={{ color: 'var(--text-faint)' }}>Profondeur</dt>
            <dd>{metadata.bitsPerSample > 0 ? `${metadata.bitsPerSample} bits` : '—'}</dd>
            <dt style={{ color: 'var(--text-faint)' }}>Canaux</dt>
            <dd>{metadata.channels === 1 ? 'Mono' : metadata.channels === 2 ? 'Stéréo' : metadata.channels}</dd>
            <dt style={{ color: 'var(--text-faint)' }}>Format</dt>
            <dd className="uppercase">{metadata.format}</dd>
          </dl>
        </div>
      )}
    </aside>
  );
}
