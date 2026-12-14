import { useEffect, useRef, useState } from 'react';
import WaveSurfer from 'wavesurfer.js';
import RegionsPlugin, { type Region } from 'wavesurfer.js/dist/plugins/regions.esm.js';
import { convertFileSrc } from '@tauri-apps/api/core';
import { formatDuration } from '../utils/ucsHelpers';
import VuMeter from './VuMeter';
import type { AudioLevels } from '../types';

export interface RegionSelection {
  start: number;
  end: number;
}

/**
 * Contexte audio partagé de l'application : le gain d'écoute est appliqué
 * ici, en amont de la sortie, indépendamment du volume du périphérique.
 */
let sharedAudioContext: AudioContext | null = null;
function getSharedAudioContext(): AudioContext {
  if (!sharedAudioContext) sharedAudioContext = new AudioContext();
  return sharedAudioContext;
}

function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

/**
 * Crêtes signées (±max absolu) par voie, réparties en seaux réguliers.
 * Sert à redessiner la forme d'onde à gain variable sans recharger l'audio.
 */
function extractSignedPeaks(data: AudioBuffer, bucketCount: number): Float32Array[] {
  const out: Float32Array[] = [];
  for (let c = 0; c < data.numberOfChannels; c++) {
    const ch = data.getChannelData(c);
    const peaks = new Float32Array(bucketCount);
    const size = ch.length / bucketCount;
    for (let b = 0; b < bucketCount; b++) {
      const start = Math.floor(b * size);
      const end = Math.min(ch.length, Math.floor((b + 1) * size));
      let max = 0;
      for (let i = start; i < end; i++) {
        if (Math.abs(ch[i]) > Math.abs(max)) max = ch[i];
      }
      peaks[b] = max;
    }
    out.push(peaks);
  }
  return out;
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
  levels: AudioLevels | null;
  onRegionChange: (region: RegionSelection | null) => void;
  registerPlayPause: (fn: (() => void) | null) => void;
}

export default function WaveformPlayer({
  audioPath,
  loopRegion,
  theme,
  levels,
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
  const [monitorDb, setMonitorDb] = useState(0);
  const [analysers, setAnalysers] = useState<AnalyserNode[]>([]);
  const gainNodeRef = useRef<GainNode | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const nodesRef = useRef<{ source: MediaElementAudioSourceNode; limiter: DynamicsCompressorNode } | null>(null);
  const splitterRef = useRef<ChannelSplitterNode | null>(null);
  const peaksRef = useRef<Float32Array[]>([]);
  const appliedGainRef = useRef(1);

  useEffect(() => {
    loopRef.current = loopRegion;
  }, [loopRegion]);

  useEffect(() => {
    if (!containerRef.current || !audioPath) return;
    const colors = readThemeColors();
    const ws = WaveSurfer.create({
      container: containerRef.current,
      // Une forme d'onde par voie de la source (mono = 1, stéréo = 2…) :
      // la présence du tableau active l'éclatement, les voies au-delà de sa
      // longueur utilisent les options de base.
      splitChannels: [{}],
      height: 96,
      waveColor: colors.wave,
      progressColor: colors.progress,
      cursorColor: colors.cursor,
      barWidth: 2,
      barGap: 1,
      barRadius: 2,
      url: convertFileSrc(audioPath),
    });
    const regions = RegionsPlugin.create();
    ws.registerPlugin(regions);
    regions.enableDragSelection({ color: colors.region });
    wsRef.current = ws;
    regionsRef.current = regions;

    // Chaîne d'écoute : source média -> gain (potar) -> analyseurs (vu-mètre,
    // une voie par canal) -> limiteur -> sortie. Le volume de l'élément média
    // reste à 1 : tout le réglage passe par le GainNode, qui peut amplifier
    // au-delà de l'unité. Les analyseurs sont branchés à la découverte du
    // nombre de voies (événement ready).
    try {
      const ctx = getSharedAudioContext();
      const source = ctx.createMediaElementSource(ws.getMediaElement());
      const gain = ctx.createGain();
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -1;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.25;
      source.connect(gain);
      gain.connect(limiter);
      limiter.connect(ctx.destination);
      gainNodeRef.current = gain;
      audioCtxRef.current = ctx;
      nodesRef.current = { source, limiter };
      gain.gain.value = dbToGain(monitorDb);
    } catch {
      // Chaîne WebAudio indisponible : lecture au volume élément normal.
      setAnalysers([]);
    }

    ws.on('play', () => {
      // Reprendre le contexte si l'autoplay policy l'avait suspendu.
      const ctx = audioCtxRef.current;
      if (ctx && ctx.state === 'suspended') void ctx.resume();
    });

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
      const data = ws.getDecodedData();
      if (data) {
        peaksRef.current = extractSignedPeaks(data, Math.min(1_000_000, Math.max(1, data.length)));
        // Vu-mètre : un analyseur par voie (un analyseur seul downmixerait).
        const ctx = audioCtxRef.current;
        const gain = gainNodeRef.current;
        if (ctx && gain && data.numberOfChannels > 0) {
          splitterRef.current?.disconnect();
          const splitter = ctx.createChannelSplitter(data.numberOfChannels);
          gain.connect(splitter);
          const list: AnalyserNode[] = [];
          for (let c = 0; c < splitter.numberOfOutputs; c++) {
            const an = ctx.createAnalyser();
            an.fftSize = 1024;
            splitter.connect(an, c);
            list.push(an);
          }
          splitterRef.current = splitter;
          setAnalysers(list);
        }
      }
      appliedGainRef.current = 1;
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
      gainNodeRef.current = null;
      splitterRef.current?.disconnect();
      splitterRef.current = null;
      setAnalysers([]);
      peaksRef.current = [];
      appliedGainRef.current = 1;
      if (nodesRef.current) {
        nodesRef.current.source.disconnect();
        nodesRef.current.limiter.disconnect();
        nodesRef.current = null;
      }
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

  useEffect(() => {
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = dbToGain(monitorDb);
    }
  }, [monitorDb]);

  /**
   * La forme d'onde suit le potar : les crêtes extraites au chargement sont
   * remises à l'échelle par le gain (écrêtage affiché à ±1) et redessinées.
   */
  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => {
      const ws = wsRef.current;
      const peaks = peaksRef.current;
      if (!ws || peaks.length === 0) return;
      const gain = dbToGain(monitorDb);
      if (Math.abs(gain - appliedGainRef.current) < 1e-6) return;
      appliedGainRef.current = gain;
      const channels = peaks.map((p) => {
        const out = new Float32Array(p.length);
        for (let i = 0; i < p.length; i++) {
          const v = p[i] * gain;
          out[i] = v > 1 ? 1 : v < -1 ? -1 : v;
        }
        return out;
      });
      const duration = ws.getDuration() || 0;
      const decoded = ws.getDecodedData();
      const scaledBuffer = {
        duration,
        length: channels[0].length,
        sampleRate: decoded?.sampleRate ?? 48000,
        numberOfChannels: channels.length,
        getChannelData: (index: number) => channels[index],
      } as unknown as AudioBuffer;
      const renderer = (ws as unknown as { renderer?: { render: (d: AudioBuffer) => void } }).renderer;
      renderer?.render(scaledBuffer);
      const t = ws.getCurrentTime();
      if (t > 0) ws.setTime(Math.min(t, duration));
    }, 120);
    return () => window.clearTimeout(timer);
  }, [monitorDb, ready]);

  const formatDb = (db: number) => (db > 0 ? `+${db.toFixed(1)}` : db.toFixed(1));

  return (
    <section className="flex gap-4 p-4 panel">
      <div className="flex-1 min-w-0 flex flex-col gap-2">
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
      </div>
      <div
        className="flex flex-col items-center gap-2 shrink-0 py-1"
        style={{ borderLeft: '1px solid var(--border)', paddingLeft: 16 }}
      >
        <div className="flex items-center gap-3">
          <VuMeter analysers={analysers} theme={theme} />
          <div className="flex flex-col items-center gap-2">
            <span
              className="label"
              style={{ writingMode: 'vertical-rl', margin: 0, letterSpacing: '0.08em' }}
            >
              Volume
            </span>
            <input
              type="range"
              min={-24}
              max={24}
              step={0.5}
              value={monitorDb}
              onChange={(e) => setMonitorDb(Number(e.target.value))}
              title="Gain d’écoute de l’application, indépendant du volume système"
              style={{ writingMode: 'vertical-lr', direction: 'rtl', width: 24, height: 180 }}
            />
            <span
              className="text-xs tabular-nums"
              style={{ color: monitorDb > 0 ? 'var(--accent-strong)' : 'var(--text-soft)' }}
            >
              {formatDb(monitorDb)}
            </span>
          </div>
        </div>
        <div className="text-xs leading-relaxed text-center" style={{ color: 'var(--text-soft)' }}>
          <div>
            <span style={{ color: 'var(--text-faint)' }}>Peak </span>
            <span className="tabular-nums">
              {levels?.peakDbfs != null ? `${levels.peakDbfs.toFixed(1)} dBFS` : '…'}
            </span>
          </div>
          <div>
            <span style={{ color: 'var(--text-faint)' }}>LUFS-I </span>
            <span className="tabular-nums">
              {levels?.lufsI != null ? `${levels.lufsI.toFixed(1)} LUFS` : '…'}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
