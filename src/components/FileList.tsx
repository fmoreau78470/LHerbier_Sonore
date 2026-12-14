import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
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
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const unlistenRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let cancelled = false;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (cancelled) return;
        const payload = event.payload;
        if (payload.type === 'over') setDragOver(true);
        else if (payload.type === 'leave') setDragOver(false);
        else if (payload.type === 'drop') {
          setDragOver(false);
          const audio = payload.paths.filter((p) =>
            AUDIO_EXTENSIONS.has(p.split('.').pop()?.toLowerCase() ?? ''),
          );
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

  const openFolder = async () => {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const dir = await open({ directory: true, title: 'Ouvrir un dossier d’enregistrements' });
    if (typeof dir !== 'string') return;
    setBusy(true);
    try {
      const entries = await invoke<FileEntry[]>('list_audio_files', { dir });
      setFiles(entries);
      setFolderName(dir.split(/[\\/]/).pop() ?? dir);
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside
      className="flex flex-col gap-3 w-72 shrink-0 p-3 overflow-y-auto panel"
      style={dragOver ? { borderColor: 'var(--accent)' } : undefined}
    >
      <div>
        <button className="btn w-full" onClick={openFolder} disabled={busy}>
          Ouvrir un dossier
        </button>
        <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--text-faint)' }}>
          Ou glissez-déposez des fichiers audio (WAV, FLAC, MP3, AIFF) n’importe où dans cette fenêtre.
        </p>
      </div>

      {folderName && (
        <div>
          <span className="label">Dossier — {folderName}</span>
          <ul className="flex flex-col gap-0.5">
            {files.map((file) => {
              const isSel = file.path === selectedPath;
              return (
                <li key={file.path}>
                  <button
                    className="w-full text-left px-2 py-1.5 rounded-md truncate text-sm"
                    style={{
                      background: isSel ? 'var(--accent-soft)' : 'transparent',
                      color: isSel ? 'var(--accent-strong)' : 'var(--text)',
                    }}
                    title={file.path}
                    onClick={() => onSelect(file)}
                  >
                    {file.name}
                  </button>
                </li>
              );
            })}
          </ul>
          {files.length === 0 && (
            <p className="text-xs mt-1" style={{ color: 'var(--text-faint)' }}>
              Aucun fichier audio dans ce dossier.
            </p>
          )}
        </div>
      )}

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
