import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import WaveSurfer from 'wavesurfer.js';
import RegionsPlugin, { type Region } from 'wavesurfer.js/dist/plugins/regions.esm.js';
import Spectrogram from 'wavesurfer.js/dist/plugins/spectrogram.esm.js';
import Timeline from 'wavesurfer.js/dist/plugins/timeline.esm.js';
import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { formatDuration } from '../utils/ucsHelpers';
import OutputPanel, { LedMeter, IS_MACOS } from './OutputPanel';
import type { AudioLevels } from '../types';

export interface RegionSelection {
  start: number;
  end: number;
}

/** Seaux de crêtes maximal (garde-fou mémoire pour les très longs fichiers). */
const PEAKS_MAX_BUCKETS = 4_000_000;

/** Divisions façon REAPER : ~300, 20 et 1 pic par seconde. */
function reapeaksDivs(sampleRate: number, length: number): number[] {
  let d0 = Math.max(4, Math.round(sampleRate / 300));
  if (Math.ceil(length / d0) > PEAKS_MAX_BUCKETS) {
    d0 = Math.max(4, Math.ceil(length / PEAKS_MAX_BUCKETS));
  }
  const d1 = Math.max(d0 + 1, Math.round(sampleRate / 20));
  const d2 = Math.max(d1 + 1, sampleRate);
  return [d0, d1, d2];
}

/** Décodage d'une valeur ReaPeaks (« RPKL » : encodage large domaine). */
function decodeReapeaksValue(v: number, encoded: boolean): number {
  if (!encoded) return v / 32767;
  if (v >= -24576 && v <= 24576) return v / 24576;
  return v > 0 ? Math.pow(2, (v - 24576) / 1024) : -Math.pow(2, (-v - 24576) / 1024);
}

/**
 * Lecture d'un conteneur ReaPeaks (REAPER) : « RPKM » (v1.0, une valeur i16
 * par voie et par seau), « RPKN » (v1.1, paires max/min i16 par voie) ou
 * « RPKL » (v1.2, mêmes paires en encodage large domaine des médias
 * flottants). Les mipmaps spectrales (-(int)'s'), spectrogramme (-(int)'g')
 * et loudness (-(int)'r'/'l') sont reconnues pour être sautées ; la mipmap
 * principale la plus fine est renvoyée en paires crête max/min par bucket,
 * par voie. Les tableaux produits sont marqués dans reapeaksChannels :
 * le tracé doit les traiter comme des crêtes par bucket, pas comme des
 * échantillons bruts.
 * L'en-tête porte mtime et taille de la source : s'ils ne correspondent pas
 * au stat courant, le cache est déclaré périmé (null).
 */
/** Tableaux de crêtes (paires max/min par bucket) issus du cache REAPER. */
const reapeaksChannels = new WeakSet<Float32Array>();

function readReapeaks(
  buf: ArrayBuffer,
  stat: { mtime: number; size: number },
): { channels: Float32Array[]; duration: number } | null {
  if (buf.byteLength < 18) return null;
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'RPKM' && magic !== 'RPKN' && magic !== 'RPKL') return null;
  const channels = dv.getUint8(4);
  const mipCount = dv.getUint8(5);
  const sampleRate = dv.getUint32(6, true);
  if (channels < 1 || channels > 16 || mipCount < 1 || mipCount > 16 || sampleRate === 0) return null;
  // Invalidation : la source a changé depuis la génération des pics.
  if (dv.getUint32(10, true) !== stat.mtime || dv.getUint32(14, true) !== stat.size) return null;
  const v1 = magic === 'RPKM';
  const encoded = magic === 'RPKL';
  // Taille en octets d'une mipmap d'après son facteur de division (négatif =
  // mipmap secondaire : spectrale, spectrogramme ou loudness).
  const mipSize = (div: number, n: number): number => {
    if (div > 0) return n * channels * (v1 ? 2 : 4);
    if (div === -0x73) return n * channels * 4; // -(int)'s' : spectrale
    if (div === -0x67) return 192 * channels; // -(int)'g' : spectrogramme
    if (div === -0x72 || div === -0x6c) return n * 8; // -(int)'r'/'l' : loudness
    return -1; // type inconnu : conteneur non analysable
  };
  const headers: { div: number; n: number }[] = [];
  let off = 18;
  for (let i = 0; i < mipCount; i++) {
    if (off + 8 > buf.byteLength) return null;
    headers.push({ div: dv.getInt32(off, true), n: dv.getUint32(off + 4, true) });
    off += 8;
  }
  // Mipmap principale la plus fine (div positif minimal, n > 0).
  let best = -1;
  for (let i = 0; i < headers.length; i++) {
    if (headers[i].div > 0 && headers[i].n > 0 && (best < 0 || headers[i].div < headers[best].div)) {
      best = i;
    }
  }
  if (best < 0) return null;
  // Les données suivent, séquentielles dans l'ordre des en-têtes.
  let bestOff = -1;
  let cursor = off;
  for (let i = 0; i < headers.length; i++) {
    const size = mipSize(headers[i].div, headers[i].n);
    if (size < 0 || cursor + size > buf.byteLength) return null;
    if (i === best) bestOff = cursor;
    cursor += size;
  }
  const { div, n } = headers[best];
  const out: Float32Array[] = [];
  for (let c = 0; c < channels; c++) {
    const arr = new Float32Array(n * 2);
    for (let b = 0; b < n; b++) {
      let hi: number;
      let lo: number;
      if (v1) {
        hi = lo = dv.getInt16(bestOff + (b * channels + c) * 2, true);
      } else {
        hi = dv.getInt16(bestOff + (b * channels + c) * 4, true);
        lo = dv.getInt16(bestOff + (b * channels + c) * 4 + 2, true);
      }
      // Format peaks de wavesurfer : paires entrelacées [max, min] par bucket.
      arr[b * 2] = decodeReapeaksValue(hi, encoded);
      arr[b * 2 + 1] = decodeReapeaksValue(lo, encoded);
    }
    reapeaksChannels.add(arr);
    out.push(arr);
  }
  // Durée approchée : les pics de REAPER s'arrêtent à la seconde entière ;
  // la durée réelle rattrape celle-ci dès que le média est chargé.
  return { channels: out, duration: (n * div) / sampleRate };
}

/**
 * Crêtes max/min par voie, à la résolution la plus fine (~300 pics/s) puis
 * dérivée en mipmaps plus grossières par regroupement min/max.
 */
function extractPeakTiers(
  data: AudioBuffer,
  divs: number[],
): { max: Float32Array[]; min: Float32Array[] }[] {
  const channels = data.numberOfChannels;
  const n0 = Math.max(1, Math.ceil(data.length / divs[0]));
  let max: Float32Array[] = [];
  let min: Float32Array[] = [];
  for (let c = 0; c < channels; c++) {
    const chData = data.getChannelData(c);
    const cmax = new Float32Array(n0);
    const cmin = new Float32Array(n0);
    for (let b = 0; b < n0; b++) {
      const start = b * divs[0];
      const end = Math.min(data.length, start + divs[0]);
      let mx = -Infinity;
      let mn = Infinity;
      for (let i = start; i < end; i++) {
        const v = chData[i];
        if (v > mx) mx = v;
        if (v < mn) mn = v;
      }
      cmax[b] = mx;
      cmin[b] = mn;
    }
    max.push(cmax);
    min.push(cmin);
  }
  const tiers = [{ max, min }];
  for (let t = 1; t < divs.length; t++) {
    const ratio = Math.max(1, Math.round(divs[t] / divs[t - 1]));
    const n = Math.max(1, Math.ceil(max[0].length / ratio));
    const nmax: Float32Array[] = [];
    const nmin: Float32Array[] = [];
    for (let c = 0; c < channels; c++) {
      const pmax = tiers[t - 1].max[c];
      const pmin = tiers[t - 1].min[c];
      const cmax = new Float32Array(n);
      const cmin = new Float32Array(n);
      for (let b = 0; b < n; b++) {
        const start = b * ratio;
        const end = Math.min(pmax.length, start + ratio);
        let mx = -Infinity;
        let mn = Infinity;
        for (let i = start; i < end; i++) {
          if (pmax[i] > mx) mx = pmax[i];
          if (pmin[i] < mn) mn = pmin[i];
        }
        cmax[b] = mx;
        cmin[b] = mn;
      }
      nmax.push(cmax);
      nmin.push(cmin);
    }
    max = nmax;
    min = nmin;
    tiers.push({ max, min });
  }
  return tiers;
}

/**
 * Écriture d'un conteneur ReaPeaks v1.1 (« RPKN »), lisible par REAPER :
 * en-tête (voies, mipmaps, taux, mtime et taille de la source), en-têtes de
 * mipmaps, puis paires max/min i16 par voie et par seau. Les crêtes au-delà
 * de ±1 sont écrêtées (limite du format i16).
 */
function buildReapeaks(
  divs: number[],
  tiers: { max: Float32Array[]; min: Float32Array[] }[],
  sampleRate: number,
  stat: { mtime: number; size: number },
): Uint8Array {
  const channels = tiers[0].max.length;
  let size = 18 + divs.length * 8;
  for (let t = 0; t < divs.length; t++) size += tiers[t].max[0].length * channels * 4;
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  out.set(new Uint8Array([0x52, 0x50, 0x4b, 0x4e]), 0); // "RPKN"
  dv.setUint8(4, channels);
  dv.setUint8(5, divs.length);
  dv.setUint32(6, sampleRate, true);
  dv.setUint32(10, stat.mtime, true);
  dv.setUint32(14, stat.size, true);
  let off = 18;
  for (let t = 0; t < divs.length; t++) {
    dv.setInt32(off, divs[t], true);
    dv.setUint32(off + 4, tiers[t].max[0].length, true);
    off += 8;
  }
  const clampI16 = (v: number) => {
    const s = Math.round(v * 32767);
    return s > 32767 ? 32767 : s < -32768 ? -32768 : s;
  };
  for (let t = 0; t < divs.length; t++) {
    const { max, min } = tiers[t];
    const n = max[0].length;
    for (let b = 0; b < n; b++) {
      for (let c = 0; c < channels; c++) {
        dv.setInt16(off, clampI16(max[c][b]), true);
        off += 2;
        dv.setInt16(off, clampI16(min[c][b]), true);
        off += 2;
      }
    }
  }
  return out;
}

/** Facteur de zoom par cran de molette ou par clic de bouton. */
const ZOOM_STEP = 1.25;

/** Zoom vertical maximal (amplification d'affichage des crêtes). */
const MAX_V_ZOOM = 16;

/**
 * Densité d'échantillons par pixel en dessous de laquelle l'aire remplie
 * cède la place à la courbe reliant les échantillons (zoom profond).
 * 50 = l'aire remplie persiste à tous les niveaux de zoom usuels ; la courbe
 * ne prend le relais que très près des échantillons individuels.
 */
const FILL_SAMPLES_PER_PX = 50;

/**
 * Tracé façon REAPER : enveloppe min/max dessinée en aire remplie (vue
 * ajustée), polyligne reliant chaque échantillon en zoom profond. La couleur
 * est celle posée par wavesurfer sur le contexte : couleur onde pour la passe
 * principale, couleur de progression pour la passe clippée sur la partie lue.
 */
function drawWaveformLine(channels: Array<Float32Array | number[]>, ctx: CanvasRenderingContext2D) {
  const width = ctx.canvas.width;
  const height = ctx.canvas.height;
  const color = String(ctx.fillStyle);
  ctx.clearRect(0, 0, width, height);
  if (width === 0 || height === 0) return;
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.lineJoin = 'round';
  const band = height / channels.length;
  // Aire remplie de l'enveloppe : colonnes top/bottom (valeur par pixel ou
  // par bucket), chemin fermé haut puis bas. Amplitude visuelle minimale d'un
  // pixel : un signal faible reste visible (fin trait autour de l'axe) sans
  // contour tracé, qui doublerait l'enveloppe d'un liseré.
  const fillEnvelope = (top: Float32Array, bottom: Float32Array, center: number, amp: number) => {
    const minSpan = 1 / amp;
    const hi = new Float32Array(width);
    const lo = new Float32Array(width);
    for (let px = 0; px < width; px++) {
      const t = top[px];
      const b = bottom[px];
      if (t !== 0 || b !== 0) {
        // Signal présent : au moins un pixel de haut, centré sur l'enveloppe.
        const mid = (t + b) / 2;
        const half = Math.max((t - b) / 2, minSpan / 2);
        hi[px] = mid + half;
        lo[px] = mid - half;
      }
    }
    ctx.beginPath();
    ctx.moveTo(0, Math.round(center - hi[0] * amp));
    for (let px = 1; px < width; px++) ctx.lineTo(px, Math.round(center - hi[px] * amp));
    for (let px = width - 1; px >= 0; px--) ctx.lineTo(px, Math.round(center - lo[px] * amp));
    ctx.closePath();
    ctx.fill();
  };
  for (let ch = 0; ch < channels.length; ch++) {
    const data = channels[ch];
    const n = data.length;
    if (n === 0) continue;
    const center = band * (ch + 0.5);
    const amp = band / 2 - 1;
    if (reapeaksChannels.has(data as Float32Array)) {
      // Crêtes du cache REAPER : paires [max, min] par bucket.
      const m = n >> 1;
      const bucketPx = width / m;
      if (bucketPx < 1) {
        // Vue ajustée : plusieurs buckets par colonne — agrégation min/max
        // par pixel avant tracé, sinon les buckets intermédiaires d'une
        // colonne sont perdus et l'enveloppe paraît hachée (aliasing).
        const top = new Float32Array(width);
        const bottom = new Float32Array(width);
        for (let b = 0; b < m; b++) {
          const hi = data[b * 2];
          const lo = data[b * 2 + 1];
          const px0 = Math.min(width - 1, Math.floor(b * bucketPx));
          const px1 = Math.min(width, Math.max(px0 + 1, Math.floor((b + 1) * bucketPx)));
          for (let px = px0; px < px1; px++) {
            if (hi > top[px]) top[px] = hi;
            if (lo < bottom[px]) bottom[px] = lo;
          }
        }
        fillEnvelope(top, bottom, center, amp);
      } else {
        // Zoom profond : chaque bucket couvre au moins un pixel — enveloppe
        // pleine à la résolution du cache (façon REAPER).
        const top = new Float32Array(width);
        const bottom = new Float32Array(width);
        for (let b = 0; b < m; b++) {
          const hi = data[b * 2];
          const lo = data[b * 2 + 1];
          const px0 = Math.min(width - 1, Math.floor(b * bucketPx));
          const px1 = Math.min(width, Math.max(px0 + 1, Math.floor((b + 1) * bucketPx)));
          for (let px = px0; px < px1; px++) {
            top[px] = hi;
            bottom[px] = lo;
          }
        }
        fillEnvelope(top, bottom, center, amp);
      }
    } else if (n >= width * FILL_SAMPLES_PER_PX) {
      // Échantillons bruts, assez denses : enveloppe min/max par pixel,
      // aire pleine.
      const top = new Float32Array(width);
      const bottom = new Float32Array(width);
      for (let px = 0; px < width; px++) {
        const s0 = Math.floor((px / width) * n);
        const s1 = Math.max(s0 + 1, Math.floor(((px + 1) / width) * n));
        let max = 0;
        let min = 0;
        for (let i = s0; i < s1; i++) {
          const v = data[i];
          if (v > max) max = v;
          if (v < min) min = v;
        }
        top[px] = max;
        bottom[px] = min;
      }
      fillEnvelope(top, bottom, center, amp);
    } else {
      // Zoom profond : chaque échantillon est posé et relié par une ligne.
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1 || 1)) * width;
        const y = Math.round(center - data[i] * amp);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }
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
 * Route la sortie du contexte vers le périphérique choisi. Sous Windows
 * (WebView2), via setSinkId. Sous macOS (WKWebView, sans setSinkId), en
 * définissant le périphérique de sortie par défaut du système via CoreAudio —
 * la webview suit toujours ce défaut ; deviceId est alors le nom système.
 */
async function applySinkId(ctx: AudioContext, deviceId: string): Promise<string | null> {
  if (IS_MACOS) {
    if (!deviceId) return null; // Périphérique système : rien à redéfinir.
    try {
      await invoke('set_default_output_device', { name: deviceId });
      return null;
    } catch (err) {
      return `sortie audio refusée : ${err}`;
    }
  }
  const sink = (ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> }).setSinkId;
  if (!sink) return 'changement de sortie non pris en charge par ce moteur';
  try {
    await sink.call(ctx, deviceId);
    return null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `sortie audio refusée : ${msg}`;
  }
}

/** Le périphérique sauvegardé n'existe plus côté système (renommage après
 * mise à jour macOS, débranchement…). */
function isMissingDeviceError(err: string): boolean {
  return err.includes('périphérique de sortie introuvable');
}

/** Conteneur de défilement interne de wavesurfer (l'« ascenseur »). */
function getScrollContainer(ws: WaveSurfer): HTMLElement | null {
  return (
    (ws as unknown as { renderer?: { scrollContainer?: HTMLElement } }).renderer?.scrollContainer ??
    null
  );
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
    marker: v('--marker', '#d9a55f'),
  };
}

/**
 * Palette du spectrogramme : interpolation des points d'arrêt vers 256
 * entrées RGBA. Thème sombre : charbon verdâtre → vert sauge → ambre →
 * blanc chaud. Thème clair : blanc cassé → vert sauge → vert forêt →
 * bleu profond → ocre (les fortes énergies restent lisibles sur les deux).
 */
function spectroColorMap(theme: 'dark' | 'light'): number[][] {
  const stops: number[][] =
    theme === 'dark'
      ? [
          [0.0, 10, 14, 12],
          [0.25, 30, 52, 40],
          [0.5, 90, 150, 100],
          [0.78, 218, 182, 96],
          [1.0, 255, 247, 226],
        ]
      : [
          [0.0, 247, 249, 245],
          [0.3, 186, 206, 182],
          [0.6, 76, 126, 92],
          [0.82, 46, 86, 138],
          [1.0, 156, 96, 32],
        ];
  const map: number[][] = [];
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let k = 0;
    while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
    const [t0, r0, g0, b0] = stops[k];
    const [t1, r1, g1, b1] = stops[k + 1];
    const f = t1 === t0 ? 0 : (t - t0) / (t1 - t0);
    map.push([
      (r0 + (r1 - r0) * f) / 255,
      (g0 + (g1 - g0) * f) / 255,
      (b0 + (b1 - b0) * f) / 255,
      1,
    ]);
  }
  return map;
}

/** Bouton rond de transport, façon REAPER (icône SVG monochrome). */
function TransportButton({
  onClick,
  title,
  primary = false,
  active = false,
  disabled = false,
  children,
}: {
  onClick: () => void;
  title: string;
  primary?: boolean;
  active?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="btn"
      onClick={onClick}
      title={title}
      disabled={disabled}
      style={{
        width: 32,
        height: 30,
        padding: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 15,
        ...(primary
          ? { background: 'var(--accent-strong)', borderColor: 'transparent', color: 'var(--bg)' }
          : active
            ? { color: 'var(--accent-strong)', borderColor: 'var(--accent-strong)' }
            : {}),
      }}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        {children}
      </svg>
    </button>
  );
}

interface WaveformPlayerProps {
  audioPath: string | null;
  /** Chemin du fichier source (clé du cache de pics ; diffère pour l'AIFF converti). */
  sourcePath: string | null;
  loopRegion: boolean;
  theme: 'dark' | 'light';
  levels: AudioLevels | null;
  /** Position (s) à restaurer dès que la lecture est prête (après remontage). */
  initialTime?: number;
  /** Relancer la lecture dès que le fichier est prêt (après remontage). */
  autoPlay?: boolean;
  /** Le remontage répare un graphe cassé : recréer le contexte audio partagé. */
  repairContext?: boolean;
  /** Le graphe ne rend plus alors que la lecture avance : demander un remontage. */
  onGraphDead?: (time: number) => void;
  onRegionChange: (region: RegionSelection | null) => void;
  registerPlayPause: (fn: (() => void) | null) => void;
  /** Action « lecture seule » (double-clic dans la liste de fichiers). */
  registerPlay?: (fn: (() => void) | null) => void;
}

export default function WaveformPlayer({
  audioPath,
  sourcePath,
  loopRegion,
  theme,
  levels,
  initialTime = 0,
  autoPlay = false,
  repairContext = false,
  onGraphDead,
  onRegionChange,
  registerPlayPause,
  registerPlay,
}: WaveformPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const regionsRef = useRef<InstanceType<typeof RegionsPlugin> | null>(null);
  /** Élément DOM de l'échelle de temps (restyle au changement de thème). */
  const timelineElRef = useRef<HTMLElement | null>(null);
  const selectedRegionRef = useRef<Region | null>(null);
  const loopRef = useRef(loopRegion);
  // Boucle : le retour au début de région ne doit se produire qu'au
  // franchissement naturel de la fin (lecture qui la traverse), pas après un
  // placement explicite de la tête de lecture au-delà de la fin (clic).
  const prevTimeRef = useRef(0);
  const clickSeekRef = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [totalTime, setTotalTime] = useState(0);
  const [vZoom, setVZoom] = useState(1);
  // Plage de la région sélectionnée (état réactif pour l'affichage
  // « Sélection : début → fin (durée) » près des contrôles de lecture).
  const [selRange, setSelRange] = useState<RegionSelection | null>(null);
  // Vue du lecteur : forme d'onde ou spectrogramme (mémorisé).
  const [viewMode, setViewMode] = useState<'onde' | 'spectre'>(() =>
    localStorage.getItem('herbier.viewMode') === 'spectre' ? 'spectre' : 'onde',
  );
  const spectroRef = useRef<InstanceType<typeof Spectrogram> | null>(null);
  // Buffer audio décodé pour le spectrogramme, mémorisé par fichier : le
  // cache ReaPeaks évite à wavesurfer tout décodage (getDecodedData() nul),
  // le spectrogramme a donc besoin de son propre décodage.
  const decodedRef = useRef<{ path: string; buffer: AudioBuffer } | null>(null);
  // Débogage du cache de pics : fenêtre d'attente et durée des opérations.
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  // Gain d'écoute conservé entre les montages (réparations) et les sessions.
  const [monitorDb, setMonitorDb] = useState(() => {
    const v = Number(localStorage.getItem('herbier.monitorDb'));
    return Number.isFinite(v) && v >= -24 && v <= 24 ? v : 0;
  });
  // Coupe-bas d'écoute (0 = aucun) : positions Aucun / 80 / 100 / 120 Hz,
  // mémorisé comme le gain d'écoute.
  const [monitorHighPassHz, setMonitorHighPassHz] = useState(() => {
    const v = Number(localStorage.getItem('herbier.monitorHighPass'));
    return [0, 80, 100, 120].includes(v) ? v : 0;
  });
  // Normalisation d'écoute : cale la région sélectionnée (ou le fichier
  // entier) sur une cible, en dBFS ou LUFS-I, pendant l'écoute. Le mode et
  // la cible sont mémorisés ; le gain calculé ne s'applique qu'au potar de
  // sortie (jamais aux fichiers, ni aux exports).
  const [monitorNorm, setMonitorNorm] = useState<'off' | 'dbfs' | 'lufs'>(() => {
    const v = localStorage.getItem('herbier.monitorNorm');
    return v === 'dbfs' || v === 'lufs' ? v : 'off';
  });
  // Cibles de normalisation d'écoute, une par mode (dBFS et LUFS-I),
  // mémorisées séparément.
  const [normTargetDbfs, setNormTargetDbfs] = useState(() => {
    const v = Number(localStorage.getItem('herbier.normTargetDbfs'));
    return Number.isFinite(v) && v >= -36 && v <= 0 ? v : -6;
  });
  const [normTargetLufs, setNormTargetLufs] = useState(() => {
    const v = Number(localStorage.getItem('herbier.normTargetLufs'));
    return Number.isFinite(v) && v >= -36 && v <= 0 ? v : -14;
  });
  const normTargetDb = monitorNorm === 'lufs' ? normTargetLufs : normTargetDbfs;
  // Gain de normalisation courant (dB), calculé par mesure de la zone
  // écoutée ; null tant que la mesure n'a pas abouti.
  const [normGainDb, setNormGainDb] = useState<number | null>(null);
  const regionLevelsCacheRef = useRef<
    { key: string; levels: AudioLevels } | null
  >(null);
  // Gain d'écoute (potard LEVEL) avant l'activation d'une normalisation :
  // restauré au retour sur Off.
  const preNormDbRef = useRef<number | null>(null);
  const [analysers, setAnalysers] = useState<AnalyserNode[]>([]);
  // Périphérique de sortie ('' = périphérique système), routé via setSinkId.
  const [outputDeviceId, setOutputDeviceId] = useState(() => localStorage.getItem('herbier.outputDevice') ?? '');
  const outputDeviceIdRef = useRef(outputDeviceId);
  const [sinkError, setSinkError] = useState<string | null>(null);
  // Repli automatique sur la sortie système quand le périphérique sauvegardé
  // a disparu : ce drapeau empêche le routage qui suit le repli d'effacer le
  // message ; un nouveau choix utilisateur le remet à zéro.
  const sinkRevertedRef = useRef(false);
  const handleOutputDeviceChange = useCallback((id: string) => {
    sinkRevertedRef.current = false;
    setOutputDeviceId(id);
  }, []);
  const gainNodeRef = useRef<GainNode | null>(null);
  // Marqueurs de repérage du fichier courant : points posés au clavier (M),
  // jamais au clic de la forme d'onde, persistés par chemin dans
  // `herbier.markers`. Sans rapport avec la région unique de découpe.
  const [markers, setMarkers] = useState<{ id: string; time: number; label: string }[]>(() => {
    const key = audioPath ?? '';
    try {
      const raw = localStorage.getItem('herbier.markers');
      const map = raw ? (JSON.parse(raw) as Record<string, { time: number; label?: string }[]>) : {};
      const list = Array.isArray(map[key]) ? map[key] : [];
      return list
        .map((m, i) => ({ id: `mk-${i}`, time: Number(m.time), label: String(m.label ?? '') }))
        .filter((m) => Number.isFinite(m.time) && m.time >= 0);
    } catch {
      return [];
    }
  });
  const markerIdRef = useRef(markers.length);
  const markersRef = useRef(markers);
  useEffect(() => {
    markersRef.current = markers;
  }, [markers]);
  // Persistance par fichier (le chemin est constant pour un montage donné :
  // le lecteur est remonté par clé à chaque changement de fichier).
  useEffect(() => {
    try {
      const raw = localStorage.getItem('herbier.markers');
      const map = raw ? JSON.parse(raw) : {};
      const key = audioPath ?? '';
      if (markers.length > 0) map[key] = markers.map(({ time, label }) => ({ time, label }));
      else delete map[key];
      localStorage.setItem('herbier.markers', JSON.stringify(map));
    } catch {
      // Stockage indisponible : les marqueurs resteront valables pour la session.
    }
  }, [markers, audioPath]);
  // Saisie rapide du libellé (Maj + M) : la position de tête est capturée à
  // l'ouverture, l'écoute n'est pas interrompue.
  const [markerEdit, setMarkerEdit] = useState<{ time: number; value: string } | null>(null);
  const addMarkerAt = (t: number, label: string) => {
    setMarkers((prev) => {
      // Pas de doublon : un marqueur existe déjà à moins de 0,15 s.
      if (prev.some((m) => Math.abs(m.time - t) < 0.15)) return prev;
      return [...prev, { id: `mk-${markerIdRef.current++}`, time: t, label }].sort((a, b) => a.time - b.time);
    });
  };
  const commitMarkerEdit = () => {
    if (markerEdit) addMarkerAt(markerEdit.time, markerEdit.value.trim());
    setMarkerEdit(null);
  };
  // Libellés des voies au-dessus des barres : G / D en stéréo, numéros au-delà.
  const channelLabels =
    analysers.length === 2 ? ['G', 'D'] : analysers.length > 2 ? analysers.map((_, i) => String(i + 1)) : [];
  // Emplacement du rack horizontal, réservé par App au-dessus de l'en-tête
  // du fichier : le rack y est transporté par portail.
  const [rackHost, setRackHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setRackHost(document.getElementById('rack-host'));
  }, []);
  // Couche des marqueurs : div posée par-dessus le conteneur wavesurfer
  // (timeline + onde/spectre), repositionnée en impératif au défilement, au
  // zoom et aux redessins — sans re-rendu React à chaque image.
  const markersLayerRef = useRef<HTMLDivElement | null>(null);
  const layoutMarkersRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!ready) return;
    const container = containerRef.current;
    const ws = wsRef.current;
    if (!container || !ws) return;
    const layer = document.createElement('div');
    layer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:5;';
    container.appendChild(layer);
    markersLayerRef.current = layer;

    const layout = () => {
      const wrapper = ws.getWrapper();
      const duration = ws.getDuration();
      if (!(duration > 0) || wrapper.clientWidth === 0) return;
      const pxPerSec = wrapper.scrollWidth / duration;
      for (const el of Array.from(layer.children) as HTMLElement[]) {
        const t = Number(el.dataset.time);
        if (!Number.isFinite(t)) continue;
        const x = Math.round(t * pxPerSec - wrapper.scrollLeft);
        el.style.display = x >= -6 && x <= wrapper.clientWidth + 6 ? 'block' : 'none';
        el.style.left = `${x}px`;
      }
    };
    layoutMarkersRef.current = layout;

    const wrapper = ws.getWrapper();
    wrapper.addEventListener('scroll', layout);
    window.addEventListener('resize', layout);
    const unZoom = ws.on('zoom', layout);
    const unRedraw = ws.on('redraw', layout);
    layout();
    return () => {
      wrapper.removeEventListener('scroll', layout);
      window.removeEventListener('resize', layout);
      unZoom();
      unRedraw();
      layer.remove();
      markersLayerRef.current = null;
    };
  }, [ready]);
  // Synchronisation des éléments DOM avec l'état des marqueurs : une ligne
  // verticale pointillée traversant l'onde (et le spectre), surmontée d'une
  // épingle triangulaire dans la bande de timeline ; clic sur l'épingle =
  // suppression, survol = info-bulle horodatage + libellé.
  useEffect(() => {
    const layer = markersLayerRef.current;
    if (!layer) return;
    const color = readThemeColors().marker;
    const keep = new Set<string>();
    for (const m of markers) {
      keep.add(m.id);
      let el = layer.querySelector<HTMLElement>(`[data-mid="${m.id}"]`);
      if (!el) {
        el = document.createElement('div');
        el.dataset.mid = m.id;
        el.dataset.time = String(m.time);
        el.style.cssText = 'position:absolute;top:0;bottom:0;width:0;pointer-events:none;';
        const line = document.createElement('div');
        line.style.cssText = `position:absolute;top:9px;bottom:0;left:-0.5px;width:1px;border-left:1px dashed ${color};opacity:0.9;`;
        const pin = document.createElement('div');
        pin.style.cssText = `position:absolute;top:0;left:-4px;width:9px;height:7px;background:${color};clip-path:polygon(0 0,100% 0,50% 100%);pointer-events:auto;cursor:pointer;`;
        pin.title = `${m.label ? `${m.label} — ` : ''}${formatDuration(m.time)}`;
        pin.addEventListener('click', (ev) => {
          ev.stopPropagation();
          setMarkers((prev) => prev.filter((x) => x.id !== m.id));
        });
        el.append(line, pin);
        layer.appendChild(el);
      } else {
        const pin = el.children[1] as HTMLElement | undefined;
        if (pin) pin.title = `${m.label ? `${m.label} — ` : ''}${formatDuration(m.time)}`;
      }
    }
    for (const el of Array.from(layer.children) as HTMLElement[]) {
      if (!keep.has(el.dataset.mid ?? '')) el.remove();
    }
    layoutMarkersRef.current();
  }, [markers, ready, theme]);
  const hpfNodeRef = useRef<BiquadFilterNode | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const nodesRef = useRef<{ source: MediaElementAudioSourceNode; limiter: DynamicsCompressorNode } | null>(null);
  const splitterRef = useRef<ChannelSplitterNode | null>(null);
  const ctxStateOffRef = useRef<(() => void) | null>(null);
  const peaksRef = useRef<Float32Array[]>([]);
  const appliedGainRef = useRef(1);

  const [loopOn, setLoopOn] = useState(loopRegion);

  useEffect(() => {
    loopRef.current = loopOn;
  }, [loopOn]);

  useEffect(() => {
    if (!containerRef.current || !audioPath) return;
    let cancelled = false;
    const colors = readThemeColors();

    const setup = async () => {
      // Remontage de réparation (repairContext) : le contexte partagé existant
      // est présumé défaillant — on le ferme et on en recrée un, faute de
      // pouvoir rattacher l'élément média à un nouveau graphe dans l'ancien.
      if (repairContext && sharedAudioContext) {
        const stale = sharedAudioContext;
        sharedAudioContext = null;
        void stale.close().catch(() => {});
      }
      // Cache de pics façon REAPER : peaks/<fichier>.reapeaks à côté de la
      // source, partagé avec REAPER. Si le conteneur existe et correspond au
      // stat de la source (mtime, taille), la forme d'onde s'affiche
      // instantanément sans décodage. Le chemin source est encodé dans
      // l'URL peaks:// (comme asset:// pour l'audio) : les octets transitent
      // en flux, sans le canal d'événements IPC qui plafonne à quelques
      // centaines de kilo-octets.
      const pathKey = sourcePath ?? audioPath;
      let cached: { channels: Float32Array[]; duration: number } | null = null;
      // Laisser peindre la fenêtre d'attente avant les opérations synchrones.
      const nextPaint = () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
      setBusyLabel('Lecture du cache de pics…');
      await nextPaint();
      if (cancelled) return;
      try {
        // Lecture du cache via asset:// : les octets transitent en flux hors
        // du canal d'événements IPC. Le stat de la source vient de
        // source_stat (IPC minuscule) et sert aussi de clé d'invalidation :
        // une source modifiée change l'URL, jamais servie d'un cache HTTP
        // périmé.
        const stat = await invoke<{ mtime: number; size: number }>('source_stat', { path: pathKey });
        if (cancelled) return;
        const seg = pathKey.replace(/[\\/]+$/, '');
        const cut = Math.max(seg.lastIndexOf('\\'), seg.lastIndexOf('/'));
        const peaksFile = `${seg.slice(0, cut)}/peaks/${seg.slice(cut + 1)}.reapeaks`;
        const resp = await fetch(`${convertFileSrc(peaksFile)}?v=${stat.mtime}-${stat.size}`);
        if (resp.ok) {
          const buf = await resp.arrayBuffer();
          if (buf.byteLength > 18) {
            cached = readReapeaks(buf, stat);
            if (cached) {
              peaksRef.current = cached.channels;
            }
          }
        }
      } catch (err) {
        console.warn('Cache de pics indisponible', err);
        // Pas de cache : analyse classique puis sauvegarde au ready.
      }
      setBusyLabel(null);

      // Élément média en mode CORS : sans crossOrigin, la requête part en
      // « no-cors », l'en-tête Access-Control-Allow-Origin du protocole asset
      // est ignoré, et Chromium réduit le graphe WebAudio au silence
      // (« MediaElementAudioSourceNode outputs zeroes due to CORS »).
      const media = document.createElement('audio');
      media.crossOrigin = 'anonymous';

      const ws = WaveSurfer.create({
        container: containerRef.current!,
        media,
        // Une forme d'onde par voie de la source (mono = 1, stéréo = 2…) :
        // la présence du tableau active l'éclatement, les voies au-delà de sa
        // longueur utilisent les options de base.
        splitChannels: [{}],
        height: 96,
        waveColor: colors.wave,
        progressColor: colors.progress,
        cursorColor: colors.cursor,
        // Tracé façon REAPER : ligne reliant les échantillons, pas de barres.
        renderFunction: drawWaveformLine,
        // Seek géré localement (écouteur clic sur le wrapper, plus bas) :
        // l'interaction native cherche en double et entre en course avec la
        // logique de boucle de région.
        interact: false,
        url: convertFileSrc(audioPath),
        ...(cached ? { peaks: cached.channels, duration: cached.duration } : {}),
      });
      const regions = RegionsPlugin.create();
      ws.registerPlugin(regions);
      regions.enableDragSelection({ color: colors.region });
      wsRef.current = ws;
      regionsRef.current = regions;

      // Échelle de temps au-dessus de la forme d'onde (façon règle REAPER).
      // « beforebegin » insère le wrapper du plugin avant .canvases dans le
      // .wrapper de wavesurfer : le div interne de la règle est en absolute
      // (top 0), il ancre donc dans le plus proche ancêtre positionné. En
      // rendant ce wrapper « relative » avec sa hauteur, il devient une bande
      // en flux de 24 px au-dessus de la vague — pas de recouvrement, et la
      // règle défile avec le contenu puisqu'elle vit dans le conteneur
      // défilant (le plugin ne translate jamais une règle externe).
      const timeline = Timeline.create({
        height: 24,
        insertPosition: 'beforebegin',
        formatTimeCallback: formatDuration,
        style: { color: colors.cursor, background: 'var(--bg-elev)' },
      });
      ws.registerPlugin(timeline);
      const timelineWrapper =
        (timeline as unknown as { timelineWrapper?: HTMLElement }).timelineWrapper ?? null;
      if (timelineWrapper) {
        timelineWrapper.style.position = 'relative';
        timelineWrapper.style.height = '24px';
        // La partie lue (.progress) et le curseur de lecture (.cursor) sont
        // des absolus ancrés à top:0 du .wrapper — soit le sommet de la bande
        // de la règle. On les descend sous la bande pour qu'ils recouvrent
        // exactement la zone des canvases.
        const waveZoneOffset = '24px';
        for (const sel of ['.progress', '.cursor']) {
          const el = ws.getWrapper().querySelector<HTMLElement>(sel);
          if (el) {
            el.style.top = waveZoneOffset;
            el.style.height = `calc(100% - ${waveZoneOffset})`;
          }
        }
      }
      timelineElRef.current = timelineWrapper;

    // Réveil du contexte audio. Il peut rester suspendu (politique d'autoplay,
    // changement ou débranchement du périphérique de sortie, veille…) : dans
    // cet état l'élément média joue dans un graphe muet — ni son, ni vu-mètre.
    const resumeCtx = () => {
      const ctx = audioCtxRef.current;
      if (ctx && ctx.state !== 'running') void ctx.resume().catch(() => {});
    };

    // Chaîne d'écoute : source média -> coupe-bas (optionnel) -> gain (potar)
    // -> analyseurs (vu-mètre, une voie par canal) -> limiteur -> sortie. Le
    // volume de l'élément média reste à 1 : tout le réglage passe par le
    // GainNode, qui peut amplifier au-delà de l'unité. Les analyseurs sont
    // branchés à la découverte du nombre de voies (événement ready).
    try {
      const ctx = getSharedAudioContext();
      const source = ctx.createMediaElementSource(ws.getMediaElement());
      // Coupe-bas d'écoute : Butterworth (Q = 1/√2) quand une coupure est
      // choisie ; sinon le filtre passe en tout-ou-rien (allpass), qui ne
      // change que la phase — bypass sans recâblage, donc sans clic.
      const hpf = ctx.createBiquadFilter();
      hpf.type = monitorHighPassHz > 0 ? 'highpass' : 'allpass';
      hpf.frequency.value = monitorHighPassHz > 0 ? monitorHighPassHz : 80;
      hpf.Q.value = Math.SQRT1_2;
      const gain = ctx.createGain();
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -1;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.25;
      source.connect(hpf);
      hpf.connect(gain);
      gain.connect(limiter);
      limiter.connect(ctx.destination);
      gainNodeRef.current = gain;
      hpfNodeRef.current = hpf;
      audioCtxRef.current = ctx;
      nodesRef.current = { source, limiter };
      gain.gain.value = dbToGain(monitorDb);
      void applySinkId(ctx, outputDeviceIdRef.current).then((err) => {
        if (err && isMissingDeviceError(err)) {
          // Périphérique disparu : retour à la sortie système pour que le son
          // reparte ; setOutputDeviceId relance le routage ci-dessous.
          sinkRevertedRef.current = true;
          setOutputDeviceId('');
          setSinkError(
            `périphérique « ${outputDeviceIdRef.current} » introuvable : sortie sur le périphérique système`,
          );
          return;
        }
        setSinkError(err);
      });
    } catch {
      // Chaîne WebAudio indisponible : lecture au volume élément normal.
      setAnalysers([]);
    }

    // Réveil systématique au démarrage de la lecture, et à chaque changement
    // d'état du contexte pendant qu'elle tourne.
    ws.on('play', resumeCtx);
    const onCtxStateChange = () => {
      if (ws.isPlaying()) resumeCtx();
    };
    audioCtxRef.current?.addEventListener('statechange', onCtxStateChange);
    ctxStateOffRef.current = () =>
      audioCtxRef.current?.removeEventListener('statechange', onCtxStateChange);

    const select = (region: Region) => {
      selectedRegionRef.current = region;
      setSelRange({ start: region.start, end: region.end });
      onRegionChange({ start: region.start, end: region.end });
    };

    // Une seule région à la fois : dès le début du tracé d'une nouvelle
    // (region-initialized, au premier mouvement du glisser — pas au
    // relâchement), la précédente est effacée.
    regions.on('region-initialized', () => {
      for (const other of regions.getRegions()) other.remove();
    });
    regions.on('region-created', (region: Region) => {
      // Glisser de quelques pixels pendant un clic crée une micro-région
      // parasite : supprimée aussitôt (une région de largeur quasi nulle
      // figerait la lecture en boucle sur place).
      if (region.end - region.start < 0.01) {
        region.remove();
        return;
      }
      // Une seule région à la fois : la création d'une nouvelle efface la
      // précédente (le tracé d'empan remplace la sélection).
      for (const other of regionsRef.current?.getRegions() ?? []) {
        if (other !== region) other.remove();
      }
      region.setOptions({ color: readThemeColors().region });
      select(region);
    });
    regions.on('region-updated', (region: Region) => {
      if (region === selectedRegionRef.current) {
        setSelRange({ start: region.start, end: region.end });
        onRegionChange({ start: region.start, end: region.end });
      }
    });
    // Clic sur la forme d'onde (dans ou hors région) : déplacer la tête de
    // lecture à la position cliquée, lecture poursuivie si elle était en
    // cours. Le seek natif de wavesurfer ne se déclenche pas de façon fiable
    // ici ; le clic dans la région est géré par le même fonction (son
    // gestionnaire stoppe la propagation avant l'écouteur du wrapper).
    const seekFromClick = (e: MouseEvent) => {
      const rect = ws.getWrapper().getBoundingClientRect();
      const duration = ws.getDuration();
      if (duration > 0 && rect.width > 0) {
        const pos = ((e.clientX - rect.left) / rect.width) * duration;
        clickSeekRef.current = true;
        // Juste sous la fin : chercher exactement à la durée déclencherait
        // « ended » et mettrait en pause.
        ws.setTime(Math.max(0, Math.min(pos, duration - 0.005)));
      }
    };
    regions.on('region-clicked', (region: Region, e: MouseEvent) => {
      e.stopPropagation();
      select(region);
      seekFromClick(e);
    });
    const wrapper = ws.getWrapper();
    wrapper.addEventListener('click', seekFromClick);

    ws.on('ready', async () => {
      setReady(true);
      setTotalTime(ws.getDuration());
      // Reprise après remontage du lecteur (réparation du graphe audio).
      if (initialTime > 0) ws.setTime(Math.min(initialTime, ws.getDuration()));
      if (autoPlay) void ws.play().catch(() => {});
      const data = ws.getDecodedData();
      if (data) {
        // Analyse et mise en cache seulement sans cache existant : trois
        // mipmaps (~300/20/1 pics par seconde), facon REAPER.
        if (peaksRef.current.length === 0) {
          setBusyLabel('Calcul des crêtes…');
          await nextPaint();
          if (cancelled) return;
          const divs = reapeaksDivs(data.sampleRate, data.length);
          const tiers = extractPeakTiers(data, divs);
          // Affichage : crête signée par seau à la résolution la plus fine.
          peaksRef.current = tiers[0].max.map((max, c) => {
            const min = tiers[0].min[c];
            const signed = new Float32Array(max.length);
            for (let i = 0; i < max.length; i++) {
              signed[i] = Math.abs(max[i]) >= Math.abs(min[i]) ? max[i] : min[i];
            }
            return signed;
          });
          try {
            const stat = await invoke<{ mtime: number; size: number }>('source_stat', { path: pathKey });
            const file = buildReapeaks(divs, tiers, data.sampleRate, stat);
            // Le conteneur complet part en POST peaks:// (chemin source encodé
            // dans l'URL, corps = fichier) : sans en-tête personnalisé, pas de
            // préflight CORS.
            void fetch(convertFileSrc(pathKey, 'peaks'), { method: 'POST', body: file })
              .then((resp) => {
                if (!resp.ok) {
                  throw new Error(`peaks:// POST ${resp.status}`);
                }
              })
              .catch((err) => {
                // Cache indisponible : l'analyse restera refaite à chaque lecture.
                console.warn('Sauvegarde du cache de pics impossible', err);
              });
          } catch {
            // Source introuvable au stat : pas de cache, l'affichage reste bon.
          }
          setBusyLabel(null);
        }
        // Décodage du PCM réel en tâche de fond quand l'affichage vient du
        // cache de pics : à fort zoom, le tracé passe des crêtes du cache
        // (~300 pics/s) aux vrais échantillons, comme REAPER. Au-delà de
        // 15 minutes, le PCM résident coûterait plus qu'il ne rapporte :
        // le tracé reste alors sur le cache.
        const PCM_LIMIT_S = 900;
        const shownFromCache =
          peaksRef.current.length > 0 &&
          reapeaksChannels.has(peaksRef.current[0] as Float32Array);
        const total = ws.getDuration();
        if (shownFromCache && total > 0 && total <= PCM_LIMIT_S) {
          void (async () => {
            try {
              const resp = await fetch(convertFileSrc(audioPath));
              if (!resp.ok) return;
              const bytes = await resp.arrayBuffer();
              if (cancelled) return;
              const pcm = await getSharedAudioContext().decodeAudioData(bytes);
              if (cancelled) return;
              const chans: Float32Array[] = [];
              for (let c = 0; c < pcm.numberOfChannels; c++) {
                chans.push(new Float32Array(pcm.getChannelData(c)));
              }
              peaksRef.current = chans;
              // wavesurfer garde son propre buffer décodé (les crêtes du
              // cache) : zoom, redimensionnement et redessins internes
              // repartent de lui. On le remplace par le PCM pour que tous
              // les redessins suivants utilisent les vrais échantillons.
              (ws as unknown as { decodedData: AudioBuffer | null }).decodedData = {
                duration: pcm.duration,
                length: pcm.length,
                sampleRate: pcm.sampleRate,
                numberOfChannels: pcm.numberOfChannels,
                getChannelData: (i: number) => chans[i],
              } as unknown as AudioBuffer;
              appliedGainRef.current = 0;
              renderScaled();
            } catch {
              // Décodage impossible : le tracé reste sur les crêtes du cache.
            }
          })();
        }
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
      resumeCtx();
      setCurrentTime(t);
      const region = selectedRegionRef.current;
      const prev = prevTimeRef.current;
      prevTimeRef.current = t;
      if (clickSeekRef.current) {
        // Placement explicite (clic) : la boucle reprendra au prochain
        // franchissement naturel de la fin de région.
        clickSeekRef.current = false;
      } else if (loopRef.current && region && prev < region.end && t >= region.end) {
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
    // Lecture seule : un double-clic sur un fichier déjà chargé ne doit pas
    // basculer en pause s'il joue déjà.
    registerPlay?.(() => {
      if (ws.isPlaying()) return;
      const region = selectedRegionRef.current;
      if (loopRef.current && region && ws.getCurrentTime() >= region.end) {
        ws.setTime(region.start);
      }
      void ws.play();
    });
  };

  void setup();

  return () => {
    cancelled = true;
    registerPlayPause(null);
    registerPlay?.(null);
    selectedRegionRef.current = null;
    regionsRef.current = null;
    timelineElRef.current = null;
    ctxStateOffRef.current?.();
    ctxStateOffRef.current = null;
    gainNodeRef.current = null;
    hpfNodeRef.current = null;
    splitterRef.current?.disconnect();
    splitterRef.current = null;
    setAnalysers([]);
    peaksRef.current = [];
    appliedGainRef.current = 1;
    setBusyLabel(null);
    if (nodesRef.current) {
      nodesRef.current.source.disconnect();
      nodesRef.current.limiter.disconnect();
      nodesRef.current = null;
    }
    const ws = wsRef.current;
    if (ws) {
      wsRef.current = null;
      ws.destroy();
    }
    setReady(false);
    setPlaying(false);
    setCurrentTime(0);
    setTotalTime(0);
    setSelRange(null);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, [audioPath, sourcePath]);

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
    if (timelineElRef.current) {
      timelineElRef.current.style.color = colors.cursor;
    }
  }, [theme]);

  // Vue spectrogramme : le plugin est monté dans le wrapper de wavesurfer
  // (canvasContainer en z 4, sous le conteneur des régions en z 5) et la
  // forme d'onde est rendue transparente (le curseur reste dessiné) :
  // régions, curseur, timeline, clic et glisser restent opérationnels et
  // synchronisés — zoom et redessins déclenchent le re-rendu du plugin.
  useEffect(() => {
    spectroRef.current?.destroy();
    spectroRef.current = null;
    const ws = wsRef.current;
    if (!ready || !ws) return;
    const colors = readThemeColors();
    if (viewMode === 'onde') {
      ws.setOptions({ waveColor: colors.wave, progressColor: colors.progress, height: 96 });
      return;
    }
    ws.setOptions({ waveColor: 'rgba(0,0,0,0)', progressColor: 'rgba(0,0,0,0)' });
    const style = getComputedStyle(document.documentElement);
    const v = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;

    let cancelled = false;
    const mount = async () => {
      // Le plugin puise dans le buffer décodé de wavesurfer. Quand la forme
      // d'onde vient du cache ReaPeaks, wavesurfer fabrique un pseudo-buffer
      // à partir des pics — sampleRate = densité de pics (quelques centaines
      // de Hz), inutilisable pour le spectrogramme. On le détecte (rythme
      // bien plus bas que tout audio réel) et on le remplace par un vrai
      // décodage du fichier, mémorisé tant que le fichier ne change pas.
      const usable = (b: AudioBuffer | null): b is AudioBuffer => !!b && b.sampleRate >= 8000;
      let buffer = ws.getDecodedData();
      if (!usable(buffer) && audioPath && decodedRef.current?.path === audioPath) {
        buffer = decodedRef.current.buffer;
        (ws as unknown as { decodedData: AudioBuffer | null }).decodedData = buffer;
      }
      if (!usable(buffer) && audioPath) {
        try {
          const resp = await fetch(convertFileSrc(audioPath));
          const decoded = await getSharedAudioContext().decodeAudioData(await resp.arrayBuffer());
          if (cancelled) return;
          decodedRef.current = { path: audioPath, buffer: decoded };
          (ws as unknown as { decodedData: AudioBuffer | null }).decodedData = decoded;
          buffer = decoded;
        } catch (err) {
          console.warn('Décodage audio pour le spectrogramme impossible', err);
          return;
        }
      }
      if (cancelled || !buffer) return;
      // Un spectre par voie, empilés : la hauteur passée au plugin est celle
      // DE CHAQUE VOIE (le plugin multiplie lui-même par le nombre de voies).
      // Elle est élargie en mode Spectre pour faciliter la lecture, puis
      // restaurée au retour en vue Onde. Échelle fixe 20 Hz – 20 kHz (bornée
      // au Nyquist pour les faibles taux d'échantillonnage).
      const channels = Math.max(1, buffer.numberOfChannels);
      const perChannel = channels > 1 ? 120 : 160;
      ws.setOptions({ height: perChannel });
      const spec = Spectrogram.create({
        // FFT 2048 + Hann : bon compromis précision fréquentielle (bourdon
        // 50 Hz, vent) / réactivité. Échelle log lisible dans le bas du
        // spectre ; un spectrogramme par voie, comme la forme d'onde.
        // autoGain : le maximum du fichier est porté au sommet de la
        // palette — sinon les points fixes du plugin (blanc à −20 dB,
        // plancher −80 dB) rendent sombres les niveaux d'écoute courants.
        autoGain: true,
        fftSamples: 2048,
        windowFunc: 'hann',
        scale: 'logarithmic',
        frequencyMin: 20,
        frequencyMax: Math.min(20000, buffer.sampleRate / 2),
        splitChannels: true,
        height: perChannel,
        // Étiquettes du plugin désactivées : leur nombre dépend de la
        // hauteur (hauteur/256×5) et l'échelle s'arrête alors avant le haut
        // (7,3 kHz pour 120 px). Une échelle maison, plus bas, garantit des
        // graduations rondes de 20 Hz à 20 kHz quelle que soit la hauteur.
        labels: false,
        colorMap: spectroColorMap(theme),
        useWebWorker: true,
      });
      // L'enregistrement fournit au plugin sa référence wavesurfer et
      // déclenche onInit : abonnements aux redessins et premier rendu. Sans
      // lui, le plugin reste hors du DOM et muet.
      ws.registerPlugin(spec);
      // Superposition absolue sous la bande de la règle de temps (24 px),
      // avec la hauteur exacte des voies empilées — sinon la deuxième voie
      // est rognée par le débordement masqué du conteneur.
      const w = (spec as unknown as { wrapper?: HTMLElement }).wrapper;
      if (w) {
        w.style.position = 'absolute';
        w.style.top = '24px';
        w.style.left = '0';
        w.style.width = '100%';
        w.style.height = `${channels * perChannel}px`;
        // Échelle de fréquences maison : colonne opaque + graduations rondes
        // (20 Hz → 20 kHz) réparties en échelle log sur chaque voie, avec
        // bornage pour rester lisibles aux extrémités.
        const freqMax = Math.min(20000, buffer.sampleRate / 2);
        const scaleCol = document.createElement('div');
        scaleCol.style.cssText = [
          'position:absolute',
          'left:0',
          'top:0',
          'width:55px',
          'height:100%',
          'z-index:9',
          `background:${v('--bg', '#101512')}`,
          'pointer-events:none',
        ].join(';');
        w.appendChild(scaleCol);
        for (let ch = 0; ch < channels; ch++) {
          for (const freq of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
            if (freq > freqMax + 1e-6) continue;
            const frac = 1 - Math.log10(freq / 20) / Math.log10(freqMax / 20);
            const px = Math.min(
              ch * perChannel + perChannel - 8,
              Math.max(ch * perChannel + 8, ch * perChannel + frac * perChannel),
            );
            const tick = document.createElement('div');
            tick.textContent = freq >= 1000 ? `${freq / 1000} kHz` : `${freq} Hz`;
            tick.style.cssText = [
              'position:absolute',
              'right:6px',
              `top:${px.toFixed(1)}px`,
              'transform:translateY(-50%)',
              'z-index:10',
              'font-size:10px',
              'font-variant-numeric:tabular-nums',
              `color:${v('--text-faint', '#8a9a8a')}`,
              'pointer-events:none',
            ].join(';');
            scaleCol.appendChild(tick);
          }
        }
        // Marquage des voies (stéréo et au-delà) : G en haut, D dessous ;
        // inutile en mono.
        const channelTags = ['G', 'D', '3', '4', '5', '6'];
        if (channels > 1) {
          for (let i = 0; i < channels && i < channelTags.length; i++) {
            const tag = document.createElement('div');
            tag.textContent = channelTags[i];
            tag.style.cssText = [
              'position:absolute',
              'left:62px',
              `top:${(((i + 0.5) / channels) * 100).toFixed(2)}%`,
              'transform:translateY(-50%)',
              'z-index:10',
              'font-size:10px',
              'font-weight:600',
              `color:${v('--text-soft', '#a8b3a5')}`,
              'background:rgba(0,0,0,0.35)',
              'padding:1px 6px',
              'border-radius:8px',
              'pointer-events:none',
            ].join(';');
            w.appendChild(tag);
          }
        }
      }
      spectroRef.current = spec;
    };
    void mount();
    return () => {
      cancelled = true;
    };
  }, [viewMode, ready, theme, audioPath]);

  const changeViewMode = (mode: 'onde' | 'spectre') => {
    setViewMode(mode);
    localStorage.setItem('herbier.viewMode', mode);
  };

  /**
   * autoPlay peut arriver après le « ready » (double-clic sur un fichier en
   * cours de chargement : le premier clic a déjà monté le lecteur, qui n'est
   * pas remonté au second) — on joue dès que la demande et l'état prêt
   * coexistent.
   */
  useEffect(() => {
    if (autoPlay && ready && wsRef.current && !wsRef.current.isPlaying()) {
      void wsRef.current.play().catch(() => {});
    }
  }, [autoPlay, ready]);

  const clearRegions = () => {
    regionsRef.current?.clearRegions();
    selectedRegionRef.current = null;
    setSelRange(null);
    onRegionChange(null);
  };

  // Raccourcis de montage à la volée (comme la touche Espace : ignorés dans
  // les champs de saisie, sous une modale ouverte, ou avec Ctrl/Cmd/Alt) :
  // I / O posent les points d'entrée et de sortie à la tête de lecture,
  // Échap / Suppr effacent la région, les flèches déplacent la tête (Maj :
  // pas fin), Début revient au début de région (ou à 0:00).
  useEffect(() => {
    /** La région mémorisée est-elle encore vivante dans le plugin ? */
    const liveRegion = () => {
      const region = selectedRegionRef.current;
      return region && regionsRef.current?.getRegions().includes(region) ? region : null;
    };
    // setOptions ne déclenche pas « region-updated » (réservé aux poignées) :
    // la propagation vers l'app et l'affichage est faite ici.
    const applyRegion = (region: Region, start: number, end: number) => {
      region.setOptions({ start, end });
      selectedRegionRef.current = region;
      setSelRange({ start, end });
      onRegionChange({ start, end });
    };
    // Poser un point d'entrée/sortie au clavier ne doit pas soudainement
    // boucler la lecture sur la région ainsi créée : la boucle est coupée.
    const disableLoop = () => {
      loopRef.current = false;
      setLoopOn(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey) return;
      const el = document.activeElement as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) {
        return;
      }
      if (document.querySelector('[data-modal-open]')) return;
      const ws = wsRef.current;
      if (!ws) return;
      const duration = ws.getDuration();
      if (!(duration > 0)) return;
      const key = e.key;
      // Alt + Flèches : sauter au marqueur suivant / précédent.
      if (e.altKey && (key === 'ArrowLeft' || key === 'ArrowRight')) {
        e.preventDefault();
        const t = ws.getCurrentTime();
        const list = markersRef.current;
        const target =
          key === 'ArrowRight'
            ? list.find((m) => m.time > t + 0.01)
            : [...list].reverse().find((m) => m.time < t - 0.01);
        if (target) ws.setTime(Math.min(target.time, duration - 0.005));
        return;
      }
      // Alt + Suppr : supprimer le marqueur calé sous la tête (±0,15 s).
      if (e.altKey && (key === 'Delete' || key === 'Backspace')) {
        e.preventDefault();
        const t = ws.getCurrentTime();
        const near = markersRef.current.find((m) => Math.abs(m.time - t) < 0.15);
        if (near) setMarkers((prev) => prev.filter((x) => x.id !== near.id));
        return;
      }
      if (e.altKey) return;
      // I : point d'entrée — la tête devient le début de la région.
      if (key === 'i' || key === 'I') {
        e.preventDefault();
        const t = ws.getCurrentTime();
        const region = liveRegion();
        if (region) {
          // In posé après l'ancien Out : la fin repart de la tête (+2 s,
          // bornée à la durée) pour garder une région valide.
          const end = t >= region.end - 1e-6 ? Math.min(duration, t + 2) : region.end;
          if (end - t < 0.01) return;
          disableLoop();
          applyRegion(region, t, end);
        } else {
          // Nouvelle région : de la tête jusqu'à la fin du fichier — ou
          // 5 s seulement au-delà de la tête quand le reste est long
          // (au-delà de 60 s) ; bornée à la durée totale.
          const end = Math.min(duration, duration - t > 60 ? t + 5 : duration);
          disableLoop();
          regionsRef.current?.addRegion({ start: t, end, color: readThemeColors().region });
        }
        return;
      }
      // O : point de sortie — la tête devient la fin de la région.
      if (key === 'o' || key === 'O') {
        e.preventDefault();
        const t = ws.getCurrentTime();
        const region = liveRegion();
        if (region) {
          // Out posé avant l'ancien In : le début recule à 2 s avant la
          // tête (borné à 0) pour garder une région valide.
          const start = t <= region.start + 1e-6 ? Math.max(0, t - 2) : region.start;
          if (t - start < 0.01) return;
          disableLoop();
          applyRegion(region, start, t);
        } else if (t >= 0.01) {
          disableLoop();
          regionsRef.current?.addRegion({ start: 0, end: t, color: readThemeColors().region });
        }
        return;
      }
      // S : bascule de vue forme d'onde / spectrogramme.
      if (key === 's' || key === 'S') {
        e.preventDefault();
        setViewMode((mode) => {
          const next = mode === 'onde' ? 'spectre' : 'onde';
          localStorage.setItem('herbier.viewMode', next);
          return next;
        });
        return;
      }
      // M : poser un marqueur à la tête (Maj + M : saisir un libellé).
      if (key === 'm' || key === 'M') {
        e.preventDefault();
        const t = ws.getCurrentTime();
        if (e.shiftKey) setMarkerEdit({ time: t, value: '' });
        else addMarkerAt(t, '');
        return;
      }
      // Échap / Suppr : effacer la région active.
      if (key === 'Escape' || key === 'Delete' || key === 'Backspace') {
        if (selectedRegionRef.current || regionsRef.current?.getRegions().length) {
          e.preventDefault();
          clearRegions();
        }
        return;
      }
      // Flèches : déplacer la tête de ±1 s (Maj : ±0,1 s).
      if (key === 'ArrowLeft' || key === 'ArrowRight') {
        e.preventDefault();
        const step = (e.shiftKey ? 0.1 : 1) * (key === 'ArrowLeft' ? -1 : 1);
        // Juste sous la fin : chercher exactement à la durée déclencherait
        // « ended » et mettrait en pause.
        ws.setTime(Math.max(0, Math.min(ws.getCurrentTime() + step, duration - 0.005)));
        return;
      }
      // Début : tête au début de la région (ou à 0:00 sans région).
      if (key === 'Home') {
        e.preventDefault();
        const region = liveRegion();
        ws.setTime(region ? region.start : 0);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (gainNodeRef.current) {
      // Gain effectif = potard LEVEL × normalisation d'écoute (si mesurée).
      const norm = normGainDb != null ? dbToGain(normGainDb) : 1;
      gainNodeRef.current.gain.value = dbToGain(monitorDb) * norm;
    }
    localStorage.setItem('herbier.monitorDb', String(monitorDb));
  }, [monitorDb, normGainDb]);

  useEffect(() => {
    localStorage.setItem('herbier.monitorNorm', monitorNorm);
  }, [monitorNorm]);

  useEffect(() => {
    localStorage.setItem('herbier.normTargetDbfs', String(normTargetDbfs));
  }, [normTargetDbfs]);

  useEffect(() => {
    localStorage.setItem('herbier.normTargetLufs', String(normTargetLufs));
  }, [normTargetLufs]);

  // Normalisation active : le potard LEVEL est forcé à 0 (il ne sert plus,
  // la normalisation fixe elle-même le gain) et désactivé ; au retour sur
  // Off, le réglage d'avant l'activation est restauré.
  useEffect(() => {
    if (monitorNorm === 'off') {
      if (preNormDbRef.current != null) {
        setMonitorDb(preNormDbRef.current);
        preNormDbRef.current = null;
      }
      return;
    }
    if (preNormDbRef.current == null) preNormDbRef.current = monitorDb;
    setMonitorDb(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monitorNorm]);

  // Calcul du gain de normalisation d'écoute : mesure FFmpeg (peak dBFS ou
  // LUFS-I) de la zone écoutée — la région sélectionnée si elle existe
  // (mesure à la demande, débattée pendant le réglage des poignées), sinon
  // les niveaux du fichier entier déjà mesurés en tâche de fond.
  useEffect(() => {
    const compute = (levels: AudioLevels) => {
      const measured = monitorNorm === 'dbfs' ? levels.peakDbfs : levels.lufsI;
      if (measured == null) {
        setNormGainDb(null);
        return;
      }
      // Bornes de sécurité : le limiteur protège la sortie, mais on évite
      // les gains extrêmes sur les zones quasi silencieuses.
      setNormGainDb(Math.min(36, Math.max(-24, normTargetDb - measured)));
    };
    if (monitorNorm === 'off') {
      setNormGainDb(null);
      return;
    }
    if (selRange) {
      const key = `${audioPath}|${selRange.start.toFixed(2)}|${selRange.end.toFixed(2)}`;
      const cached = regionLevelsCacheRef.current;
      if (cached && cached.key === key) {
        compute(cached.levels);
        return;
      }
      // Débounce : le glisser des poignées met à jour la région en continu.
      const timer = setTimeout(() => {
        void invoke<AudioLevels>('measure_levels', {
          path: audioPath,
          startSec: selRange.start,
          endSec: selRange.end,
        })
          .then((lv) => {
            regionLevelsCacheRef.current = { key, levels: lv };
            compute(lv);
          })
          .catch(() => setNormGainDb(null));
      }, 400);
      return () => clearTimeout(timer);
    }
    if (levels) {
      compute(levels);
    } else {
      setNormGainDb(null);
    }
  }, [monitorNorm, normTargetDb, selRange, audioPath, levels]);

  // Coupe-bas d'écoute : bascule highpass/allpass et fréquence de coupure
  // (transition lissée pour éviter tout clic en cours d'écoute).
  useEffect(() => {
    const hpf = hpfNodeRef.current;
    if (hpf) {
      hpf.type = monitorHighPassHz > 0 ? 'highpass' : 'allpass';
      hpf.frequency.setTargetAtTime(monitorHighPassHz > 0 ? monitorHighPassHz : 80, hpf.context.currentTime, 0.01);
    }
    localStorage.setItem('herbier.monitorHighPass', String(monitorHighPassHz));
  }, [monitorHighPassHz]);

  // Routage de la sortie vers le périphérique choisi (setSinkId), et
  // persistance du choix entre les sessions.
  useEffect(() => {
    outputDeviceIdRef.current = outputDeviceId;
    localStorage.setItem('herbier.outputDevice', outputDeviceId);
    const ctx = audioCtxRef.current;
    if (!ctx) {
      setSinkError(null);
      return;
    }
    let cancelled = false;
    void applySinkId(ctx, outputDeviceId).then((err) => {
      if (cancelled) return;
      if (err && isMissingDeviceError(err)) {
        // Périphérique disparu (renommage après mise à jour macOS,
        // débranchement…) : retour à la sortie système pour que le son
        // reparte ; le message reste jusqu'au prochain choix utilisateur.
        sinkRevertedRef.current = true;
        setOutputDeviceId('');
        setSinkError(
          `périphérique « ${outputDeviceId} » introuvable : sortie sur le périphérique système`,
        );
        return;
      }
      if (outputDeviceId === '' && sinkRevertedRef.current) return; // garde le message du repli
      sinkRevertedRef.current = false;
      setSinkError(err);
    });
    return () => {
      cancelled = true;
    };
  }, [outputDeviceId]);

  /**
   * Redessine la forme d'onde avec le gain d'écoute, la normalisation
   * d'écoute et le zoom vertical appliqués aux crêtes extraites au
   * chargement (écrêtage affiché à ±1). La position de défilement est
   * préservée.
   */
  const renderScaled = () => {
    const ws = wsRef.current;
    const peaks = peaksRef.current;
    if (!ws || peaks.length === 0) return;
    const norm = normGainDb != null ? dbToGain(normGainDb) : 1;
    const gain = dbToGain(monitorDb) * norm * vZoom;
    if (Math.abs(gain - appliedGainRef.current) < 1e-6) return;
    appliedGainRef.current = gain;
    const channels = peaks.map((p) => {
      const out = new Float32Array(p.length);
      for (let i = 0; i < p.length; i++) {
        const v = p[i] * gain;
        out[i] = v > 1 ? 1 : v < -1 ? -1 : v;
      }
      if (reapeaksChannels.has(p)) reapeaksChannels.add(out);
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
    const scroll = getScrollContainer(ws);
    const prevLeft = scroll?.scrollLeft ?? 0;
    renderer?.render(scaledBuffer);
    const t = ws.getCurrentTime();
    if (t > 0) ws.setTime(Math.min(t, duration));
    if (scroll) scroll.scrollLeft = prevLeft;
  };

  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(renderScaled, 120);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monitorDb, normGainDb, vZoom, ready]);

  /**
   * Zoom horizontal d'un facteur donné, ancré au pointeur de lecture : la tête
   * garde sa position à l'écran (si elle est visible), sinon elle est centrée.
   */
  const hZoomStep = useCallback((factor: number) => {
    const ws = wsRef.current;
    if (!ws) return;
    const duration = ws.getDuration();
    const scroll = getScrollContainer(ws);
    if (!duration || !scroll) return;
    const fitPx = scroll.clientWidth / duration;
    const curPx = scroll.scrollWidth / duration;
    let next = curPx * factor;
    if (next <= fitPx * 1.05) next = 0;
    const t = ws.getCurrentTime();
    const playheadX = t * curPx - scroll.scrollLeft;
    const anchorX =
      playheadX >= 0 && playheadX <= scroll.clientWidth ? playheadX : scroll.clientWidth / 2;
    ws.zoom(next);
    const newPx = scroll.scrollWidth / duration;
    scroll.scrollLeft = t * newPx - anchorX;
  }, []);

  /**
   * Contrôles souris : molette = zoom horizontal (ancré au pointeur de lecture),
   * Ctrl/Cmd + molette = déplacement horizontal, Maj + molette = zoom vertical,
   * Alt + clic gauche = remise à zéro des deux zooms.
   */
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !ready) return;
    const onWheel = (e: WheelEvent) => {
      const ws = wsRef.current;
      if (!ws) return;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const scroll = getScrollContainer(ws);
        if (scroll) {
          const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
          scroll.scrollLeft += delta * 2;
        }
      } else if (e.shiftKey) {
        e.preventDefault();
        setVZoom((z) => Math.min(MAX_V_ZOOM, Math.max(1, z * (e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP))));
      } else {
        e.preventDefault();
        hZoomStep(e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0 || !e.altKey) return;
      e.preventDefault();
      setVZoom(1);
      wsRef.current?.zoom(0);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('mousedown', onMouseDown);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('mousedown', onMouseDown);
    };
  }, [ready, hZoomStep]);

  /**
   * Surveillance du graphe audio : si la lecture avance (le temps progresse)
   * mais que tous les analyseurs restent à zéro numérique pendant 2 s, le
   * graphe est mort (périphérique de sortie disparu, contexte muet…) — ni le
   * son ni le vu-mètre ne reviendront. La seule réparation fiable est de
   * reconstruire le graphe et le contexte : on demande le remontage.
   * Garde-fous : il faut avoir entendu du son depuis le montage (un début de
   * prise muet n'est pas une panne), et les fichiers quasi silencieux sont
   * exclus (le vu-mètre ne bougerait pas de toute façon).
   */
  useEffect(() => {
    if (!ready || analysers.length === 0 || !onGraphDead) return;
    if (levels?.peakDbfs != null && levels.peakDbfs < -60) return;
    let deadTicks = 0;
    let lastTime = -1;
    let staleTicks = 0;
    let heard = false;
    let fired = false;
    const buf = new Float32Array(1024);
    const timer = window.setInterval(() => {
      const ws = wsRef.current;
      if (!ws || !ws.isPlaying()) {
        deadTicks = 0;
        return;
      }
      const t = ws.getCurrentTime();
      if (Math.abs(t - lastTime) < 1e-4) {
        // Élément bloqué (mise en mémoire tampon) : pas un graphe mort.
        staleTicks += 1;
        if (staleTicks > 4) deadTicks = 0;
        lastTime = t;
        return;
      }
      staleTicks = 0;
      lastTime = t;
      let silent = true;
      for (const an of analysers) {
        an.getFloatTimeDomainData(buf);
        for (let i = 0; i < buf.length; i++) {
          if (buf[i] !== 0) {
            silent = false;
            break;
          }
        }
        if (!silent) break;
      }
      if (!silent) {
        heard = true;
        deadTicks = 0;
        return;
      }
      if (!heard) return;
      deadTicks += 1;
      if (deadTicks >= 8 && !fired) {
        fired = true;
        console.warn('Graphe audio muet pendant la lecture : remontage du lecteur.');
        onGraphDead(t);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [ready, analysers, onGraphDead, levels]);

  /**
   * Changement de périphérique audio (REAPER en mode exclusif, casque
   * branché ou débranché…) : la sortie WebAudio peut rester accrochée au
   * périphérique disparu. Pendant la lecture, on reconstruit le graphe
   * immédiatement plutôt que d'attendre la détection de silence.
   */
  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md || !onGraphDead) return;
    let debounce = 0;
    const onDeviceChange = () => {
      const ws = wsRef.current;
      if (!ws?.isPlaying()) return;
      window.clearTimeout(debounce);
      debounce = window.setTimeout(() => {
        const w = wsRef.current;
        if (w?.isPlaying()) {
          console.warn('Périphérique audio changé pendant la lecture : remontage du lecteur.');
          onGraphDead(w.getCurrentTime());
        }
      }, 300);
    };
    md.addEventListener('devicechange', onDeviceChange);
    return () => {
      window.clearTimeout(debounce);
      md.removeEventListener('devicechange', onDeviceChange);
    };
  }, [onGraphDead]);


  return (
    <>
      {rackHost &&
        createPortal(
          <OutputPanel
            monitorDb={monitorDb}
            onMonitorChange={setMonitorDb}
            monitorHighPassHz={monitorHighPassHz}
            onMonitorHighPassChange={setMonitorHighPassHz}
            monitorNorm={monitorNorm}
            onMonitorNormChange={setMonitorNorm}
            monitorNormTargetDb={normTargetDb}
            onMonitorNormTargetChange={(db) => {
              if (monitorNorm === 'lufs') setNormTargetLufs(db);
              else setNormTargetDbfs(db);
            }}
            normGainDb={normGainDb}
            normOnRegion={!!selRange}
            monitorDisabled={monitorNorm !== 'off'}
            outputDeviceId={outputDeviceId}
            onOutputDeviceChange={handleOutputDeviceChange}
            sinkError={sinkError}
            peakDbfs={levels?.peakDbfs ?? null}
            lufsI={levels?.lufsI ?? null}
          />,
          rackHost,
        )}
      <section className="flex gap-4 p-4 panel">
      <div className="flex-1 min-w-0 flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <TransportButton
            onClick={() => {
              const ws = wsRef.current;
              if (!ws) return;
              const region = selectedRegionRef.current;
              ws.setTime(loopRef.current && region ? region.start : 0);
            }}
            title="Retour au début (début de la région si boucle)"
            disabled={!ready}
          >
            <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
          </TransportButton>
          <TransportButton
            onClick={() => {
              const ws = wsRef.current;
              if (ws) ws.setTime(Math.max(0, ws.getCurrentTime() - 2));
            }}
            title="Rembobiner 2 s"
            disabled={!ready}
          >
            <path d="M11 18V6l-8.5 6 8.5 6zm.5-6l8.5 6V6l-8.5 6z" />
          </TransportButton>
          <TransportButton
            onClick={() => wsRef.current?.playPause()}
            title="Lecture / Pause (Espace)"
            primary
            disabled={!ready}
          >
            {playing ? <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" /> : <path d="M8 5v14l11-7z" />}
          </TransportButton>
          <TransportButton
            onClick={() => {
              const ws = wsRef.current;
              if (!ws) return;
              ws.pause();
              const region = selectedRegionRef.current;
              ws.setTime(loopRef.current && region ? region.start : 0);
            }}
            title="Stop et retour au début"
            disabled={!ready}
          >
            <path d="M6 6h12v12H6z" />
          </TransportButton>
          <TransportButton
            onClick={() => setLoopOn((v) => !v)}
            title="Boucler la région"
            active={loopOn}
            disabled={!ready}
          >
            <path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z" />
          </TransportButton>
          <span className="text-sm tabular-nums ml-2" style={{ color: 'var(--text-soft)' }}>
            {formatDuration(currentTime)} / {formatDuration(totalTime)}
          </span>
          <div className="ml-auto flex items-center gap-3 text-sm" style={{ color: 'var(--text-soft)' }}>
            <div className="flex items-center rounded-md overflow-hidden" style={{ border: '1px solid var(--border)' }}>
              {(['onde', 'spectre'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className="px-2 py-0.5"
                  style={
                    viewMode === mode
                      ? { background: 'var(--accent-soft)', color: 'var(--accent-strong)' }
                      : { color: 'var(--text-faint)' }
                  }
                  title={mode === 'onde' ? 'Forme d’onde (S pour basculer)' : 'Spectrogramme (S pour basculer)'}
                  onClick={() => changeViewMode(mode)}
                >
                  {mode === 'onde' ? 'Onde' : 'Spectre'}
                </button>
              ))}
            </div>
            {markers.length > 0 && (
              <button
                type="button"
                className="px-2 py-0.5 text-xs"
                style={{ color: 'var(--text-faint)', border: '1px solid var(--border)', borderRadius: 4 }}
                title="Effacer tous les marqueurs de ce fichier"
                onClick={() => setMarkers([])}
              >
                Effacer marqueurs
              </button>
            )}
            {markerEdit && (
              <input
                autoFocus
                className="text-xs"
                style={{
                  width: 150,
                  padding: '2px 6px',
                  background: 'var(--bg-elev)',
                  border: '1px solid var(--border)',
                  borderRadius: 4,
                  color: 'var(--text)',
                }}
                placeholder={`Libellé (à ${formatDuration(markerEdit.time)})`}
                value={markerEdit.value}
                onChange={(e) => setMarkerEdit({ time: markerEdit.time, value: e.target.value })}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') commitMarkerEdit();
                  else if (e.key === 'Escape') setMarkerEdit(null);
                }}
                onBlur={() => setMarkerEdit(null)}
              />
            )}
            {selRange && (
              <span className="tabular-nums" style={{ color: 'var(--accent-strong)' }}>
                Sélection : {formatDuration(selRange.start)} → {formatDuration(selRange.end)} (
                {formatDuration(selRange.end - selRange.start)})
              </span>
            )}
          </div>
        </div>
        <div className="flex gap-3 items-stretch">
          <div className="relative flex-1 min-w-0">
            <div ref={containerRef} className="min-h-[120px]" />
            {busyLabel && (
              <div
                className="absolute inset-0 flex items-center justify-center"
                style={{ background: 'color-mix(in srgb, var(--bg) 70%, transparent)' }}
              >
                <div className="panel px-4 py-3 text-sm">
                  <div className="font-medium">Analyse du fichier</div>
                  <div style={{ color: 'var(--text-soft)' }}>{busyLabel}</div>
                </div>
              </div>
            )}
          </div>
          {analysers.length > 0 && (
            <div className="flex flex-col justify-center shrink-0">
              <LedMeter
                analysers={analysers}
                theme={theme}
                labels={channelLabels}
              />
            </div>
          )}
        </div>
        <div
          className="text-[11px] leading-relaxed grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 items-baseline"
          style={{ color: 'var(--text-faint)' }}
        >
          <span style={{ color: 'var(--text-soft)' }}>Lecture</span>
          <span>
            Espace : lecture/pause (hors champs de saisie) · Flèches : ±1 s (Maj : ±0,1 s) ·
            Début : début de région
          </span>
          <span style={{ color: 'var(--text-soft)' }}>Région</span>
          <span>
            Tracer sur l’onde pour créer · poignées : ajuster · clic : tête de lecture (clic région :
            sélection) · I / O : début/fin · Échap : effacer
          </span>
          <span style={{ color: 'var(--text-soft)' }}>Marqueurs</span>
          <span>
            M : poser à la tête (Maj+M : libellé) · Alt+Flèches : préc./suiv. · Alt+Suppr : sous la
            tête · clic épingle : supprimer
          </span>
          <span style={{ color: 'var(--text-soft)' }}>Vue &amp; zoom</span>
          <span>
            S : onde/spectre · Molette : zoom horizontal · Ctrl/Cmd+molette : défilement ·
            Maj+molette : zoom vertical · Alt+clic : réinitialiser
          </span>
        </div>
      </div>
    </section>
    </>
  );
}
