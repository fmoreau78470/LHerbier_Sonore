import { useEffect, useRef, useState } from 'react';
import WaveSurfer from 'wavesurfer.js';
import RegionsPlugin, { type Region } from 'wavesurfer.js/dist/plugins/regions.esm.js';
import { convertFileSrc } from '@tauri-apps/api/core';
import { formatDuration } from '../utils/ucsHelpers';

export interface RegionSelection {
  start: number;
  end: number;
}

/**
 * Le canvas de wavesurfer ne résout pas les variables CSS : il faut lire les
 * couleurs calculées du thème au moment du dessin.
 */
function readThemeColors() {
  const style = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    wave: v('--wave', '#6f8a6a'),
    progress: v('--wave-progress', '#b5d1ab'),
    cursor: v('--accent-strong', '#b5d1ab'),
    region: v('--region', 'rgba(157, 187, 148, 0.18)'),
  };
}

interface WaveformPlayerProps {
  audioPath: string | null;
  loopRegion: boolean;
  theme: 'dark' | 'light';
  onRegionChange: (region: RegionSelection | null) => void;
  registerPlayPause: (fn: (() => void) | null) => void;
}

export default function WaveformPlayer({
  audioPath,
  loopRegion,
  theme,
  onRegionChange,
  registerPlayPause,
}: WaveformPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const regionsRef = useRef<InstanceType<typeof RegionsPlugin> | null>(null);
  const selectedRegionRef = useRef<Region | null>(null);
  const loopRef = useRef(loopRegion);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [totalTime, setTotalTime] = useState(0);
  const [zoom, setZoom] = useState(20);

  useEffect(() => {
    loopRef.current = loopRegion;
  }, [loopRegion]);

  useEffect(() => {
    if (!containerRef.current || !audioPath) return;
    const colors = readThemeColors();
    const ws = WaveSurfer.create({
      container: containerRef.current,
      waveColor: colors.wave,
      progressColor: colors.progress,
      cursorColor: colors.cursor,
      barWidth: 2,
      barGap: 1,
      barRadius: 2,
      height: 120,
      url: convertFileSrc(audioPath),
    });
    const regions = RegionsPlugin.create();
    ws.registerPlugin(regions);
    regions.enableDragSelection({ color: colors.region });
    wsRef.current = ws;
    regionsRef.current = regions;

    const select = (region: Region) => {
      selectedRegionRef.current = region;
      onRegionChange({ start: region.start, end: region.end });
    };

    regions.on('region-created', (region: Region) => {
      region.setOptions({ color: readThemeColors().region });
      select(region);
    });
    regions.on('region-updated', (region: Region) => {
      if (region === selectedRegionRef.current) {
        onRegionChange({ start: region.start, end: region.end });
      }
    });
    regions.on('region-clicked', (region: Region, e: MouseEvent) => {
      e.stopPropagation();
      select(region);
      region.play();
    });

    ws.on('ready', () => {
      setReady(true);
      setTotalTime(ws.getDuration());
    });
    ws.on('play', () => setPlaying(true));
    ws.on('pause', () => setPlaying(false));
    ws.on('finish', () => setPlaying(false));
    ws.on('timeupdate', (t: number) => {
      setCurrentTime(t);
      const region = selectedRegionRef.current;
      if (loopRef.current && region && t >= region.end) {
        ws.setTime(region.start);
        if (!ws.isPlaying()) void ws.play();
      }
    });

    registerPlayPause(() => {
      const region = selectedRegionRef.current;
      if (ws.isPlaying()) {
        ws.pause();
      } else if (loopRef.current && region && ws.getCurrentTime() >= region.end) {
        ws.setTime(region.start);
        void ws.play();
      } else {
        void ws.play();
      }
    });

    return () => {
      registerPlayPause(null);
      selectedRegionRef.current = null;
      regionsRef.current = null;
      wsRef.current = null;
      setReady(false);
      setPlaying(false);
      setCurrentTime(0);
      setTotalTime(0);
      ws.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioPath]);

  useEffect(() => {
    const colors = readThemeColors();
    wsRef.current?.setOptions({
      waveColor: colors.wave,
      progressColor: colors.progress,
      cursorColor: colors.cursor,
    });
    for (const region of regionsRef.current?.getRegions() ?? []) {
      region.setOptions({ color: colors.region });
    }
  }, [theme]);

  const clearRegions = () => {
    regionsRef.current?.clearRegions();
    selectedRegionRef.current = null;
    onRegionChange(null);
  };

  return (
    <section className="flex flex-col gap-2 p-4 panel">
      <div className="flex items-center gap-3">
        <button
          className="btn btn-primary w-24"
          onClick={() => wsRef.current?.playPause()}
          disabled={!ready}
        >
          {playing ? 'Pause' : 'Lecture'}
        </button>
        <span className="text-sm tabular-nums" style={{ color: 'var(--text-soft)' }}>
          {formatDuration(currentTime)} / {formatDuration(totalTime)}
        </span>
        <label className="flex items-center gap-2 ml-4 text-sm" style={{ color: 'var(--text-soft)' }}>
          <input
            type="checkbox"
            defaultChecked={loopRegion}
            onChange={(e) => {
              loopRef.current = e.target.checked;
            }}
          />
          Boucler la région
        </label>
        <div className="ml-auto flex items-center gap-2 text-sm" style={{ color: 'var(--text-soft)' }}>
          <span>Zoom</span>
          <input
            type="range"
            min={0}
            max={200}
            value={zoom}
            onChange={(e) => {
              const v = Number(e.target.value);
              setZoom(v);
              wsRef.current?.zoom(v);
            }}
            className="w-36"
          />
          <button className="btn" onClick={clearRegions} disabled={!ready} title="Effacer toutes les régions">
            Effacer régions
          </button>
        </div>
      </div>
      <div ref={containerRef} className="min-h-[120px]" />
      <p className="text-xs" style={{ color: 'var(--text-faint)' }}>
        Tracez sur la forme d’onde pour créer une région ; ajustez les poignées, cliquez une région pour
        la sélectionner. La touche Espace démarre ou met en pause (hors champs de saisie).
      </p>
    </section>
  );
}
