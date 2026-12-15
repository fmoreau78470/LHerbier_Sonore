import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';

import Knob from './Knob';

/** Bornes du potard LEVEL. Le minimum (-72 dB) est affiché « −∞ ». */
const KNOB_MIN_DB = -72;
const KNOB_MAX_DB = 24;

/** Graduation du vu-mètre à barres : -48 à +6 dBFS. */
const MIN_DB = -48;
const MAX_DB = 6;
const BAR_WIDTH = 20;
const BAR_GAP = 2;
const METER_HEIGHT = 168;

const AMBER = '#d9c08f';

interface OutputPanelProps {
  /** Gain d'écoute courant, en dB. */
  monitorDb: number;
  onMonitorChange: (db: number) => void;
  /** Coupe-bas d'écoute courant, en Hz (0 = aucun). */
  monitorHighPassHz: number;
  onMonitorHighPassChange: (hz: number) => void;
  /** Normalisation d'écoute : 'off' | 'dbfs' | 'lufs'. */
  monitorNorm: 'off' | 'dbfs' | 'lufs';
  onMonitorNormChange: (mode: 'off' | 'dbfs' | 'lufs') => void;
  /** Cible de la normalisation d'écoute, en dB. */
  monitorNormTargetDb: number;
  onMonitorNormTargetChange: (db: number) => void;
  /** Gain de normalisation appliqué (dB), null tant que non mesuré. */
  normGainDb: number | null;
  /** True si la normalisation porte sur la région sélectionnée. */
  normOnRegion: boolean;
  /** True quand une normalisation d'écoute est active : potard LEVEL figé à 0. */
  monitorDisabled?: boolean;
  /** Périphérique de sortie sélectionné ('' = périphérique système). */
  outputDeviceId: string;
  onOutputDeviceChange: (deviceId: string) => void;
  /** Erreur du routage de sortie (setSinkId), affichée sous le bandeau. */
  sinkError?: string | null;
  /** Rack en palette flottante déplaçable et repliable. */
  floating: boolean;
  /** Niveaux mesurés du fichier, affichés en pied de rack. */
  peakDbfs: number | null;
  lufsI: number | null;
}

function readColors() {
  const style = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    border: v('--border', '#2f372f'),
    green: v('--ok', '#a5c99a'),
    amber: AMBER,
    red: v('--danger', '#d99a8f'),
    peak: v('--text-faint', '#7a8478'),
    faint: v('--text-faint', '#7a8478'),
    soft: v('--text-soft', '#a8b3a5'),
  };
}

/* ------------------------------------------------------------------ */
/* Vu-mètre à barres : une barre segmentée par voie de la source.      */
/* ------------------------------------------------------------------ */

export function LedMeter({
  analysers,
  theme,
  height = METER_HEIGHT,
  labels,
}: {
  analysers: AnalyserNode[];
  theme: 'dark' | 'light';
  height?: number;
  /** Libellé affiché au-dessus de chaque barre (p. ex. G / D en stéréo). */
  labels?: string[];
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const analysersRef = useRef<AnalyserNode[]>(analysers);
  const peaksRef = useRef<number[]>([]);
  const peakAtRef = useRef<number[]>([]);

  useEffect(() => {
    analysersRef.current = analysers;
    peaksRef.current = analysers.map((_, i) => peaksRef.current[i] ?? MIN_DB);
    peakAtRef.current = analysers.map((_, i) => peakAtRef.current[i] ?? 0);
  }, [analysers]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const colors = readColors();
    const buf = new Float32Array(1024);
    let raf = 0;

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w === 0 || h === 0) return;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const innerTop = 3;
      const innerBottom = h - 3;
      const yFor = (d: number) =>
        innerBottom - ((Math.min(Math.max(d, MIN_DB), MAX_DB) - MIN_DB) / (MAX_DB - MIN_DB)) * (innerBottom - innerTop);

      const nodes = analysersRef.current;

      // Graduation à droite des barres : tiret sur chaque barre + libellé.
      const barZoneW = nodes.length * (BAR_WIDTH + BAR_GAP) - BAR_GAP;
      ctx.font = '9px ui-sans-serif, system-ui';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillStyle = colors.faint;
      for (const mark of [0, -6, -12, -24, -36, -48]) {
        const y = Math.round(yFor(mark));
        ctx.fillStyle = colors.border;
        for (let c = 0; c < nodes.length; c++) {
          ctx.fillRect(c * (BAR_WIDTH + BAR_GAP) + BAR_WIDTH + 1, y, 3, 1);
        }
        ctx.fillStyle = colors.faint;
        ctx.fillText(String(mark), barZoneW + 6, y);
      }

      for (let c = 0; c < nodes.length; c++) {
        const x0 = c * (BAR_WIDTH + BAR_GAP);

        // Niveau de la voie
        let db = MIN_DB;
        const an = nodes[c];
        if (an) {
          an.getFloatTimeDomainData(buf);
          let peak = 0;
          for (let i = 0; i < buf.length; i++) {
            const a = Math.abs(buf[i]);
            if (a > peak) peak = a;
          }
          if (peak > 0) db = 20 * Math.log10(peak);
        }

        // Crête retenue par voie
        if (db >= (peaksRef.current[c] ?? MIN_DB)) {
          peaksRef.current[c] = db;
          peakAtRef.current[c] = now;
        } else if (now - (peakAtRef.current[c] ?? 0) > 900) {
          peaksRef.current[c] = Math.max(MIN_DB, (peaksRef.current[c] ?? MIN_DB) - 0.4);
        }

        // Cadre et segments
        ctx.strokeStyle = colors.border;
        ctx.strokeRect(x0 + 0.5, 0.5, BAR_WIDTH - 1, h - 1);
        const segH = 4;
        const gap = 2;
        for (let y = innerBottom - segH; y >= innerTop; y -= segH + gap) {
          const segDb = MIN_DB + ((innerBottom - segH - y) / (innerBottom - innerTop)) * (MAX_DB - MIN_DB);
          ctx.fillStyle = segDb > -3 ? colors.red : segDb > -12 ? colors.amber : colors.green;
          ctx.globalAlpha = segDb <= db ? 1 : 0.13;
          ctx.fillRect(x0 + 3, y, BAR_WIDTH - 6, segH);
          ctx.globalAlpha = 1;
        }

        // Repère 0 dBFS
        ctx.fillStyle = colors.red;
        ctx.fillRect(x0, Math.round(yFor(0)), BAR_WIDTH, 1);

        // Marqueur de crête
        if ((peaksRef.current[c] ?? MIN_DB) > MIN_DB) {
          ctx.fillStyle = colors.peak;
          ctx.fillRect(x0 + 1, Math.round(yFor(peaksRef.current[c])) - 1, BAR_WIDTH - 2, 2);
        }
      }
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [theme]);

  const width = Math.max(BAR_WIDTH, analysers.length * (BAR_WIDTH + BAR_GAP) - BAR_GAP) + 26;
  return (
    <div className="flex flex-col items-center" style={{ width }}>
      {labels && labels.length > 0 && (
        <div className="flex text-[9px] leading-none mb-1" style={{ color: 'var(--text-faint)' }}>
          {labels.map((l, i) => (
            <span
              key={i}
              style={{ width: BAR_WIDTH, marginRight: i < labels.length - 1 ? BAR_GAP : 0, textAlign: 'center' }}
            >
              {l}
            </span>
          ))}
        </div>
      )}
      <canvas ref={canvasRef} style={{ width, height }} aria-label="Vu-mètre" />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Potard LEVEL : glisser verticalement, molette, double-clic = 0 dB.  */
/* ------------------------------------------------------------------ */

function LevelKnob({
  valueDb,
  onChange,
  disabled = false,
}: {
  valueDb: number;
  onChange: (db: number) => void;
  disabled?: boolean;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<{ y: number; db: number } | null>(null);
  const colors = readColors();

  const clamp = (db: number) => Math.min(KNOB_MAX_DB, Math.max(KNOB_MIN_DB, Math.round(db * 2) / 2));
  /** Les changements sont ignorés quand une normalisation d'écoute pilote le gain. */
  const apply = (db: number) => {
    if (!disabled) onChange(clamp(db));
  };

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (disabled) return;
      const step = e.shiftKey ? 0.25 : 1;
      apply(valueDb - Math.sign(e.deltaY) * step);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valueDb, onChange, disabled]);

  const angleFor = (db: number) => {
    const t = (Math.min(Math.max(db, KNOB_MIN_DB), KNOB_MAX_DB) - KNOB_MIN_DB) / (KNOB_MAX_DB - KNOB_MIN_DB);
    return -135 + t * 270;
  };
  const polar = (r: number, deg: number): [number, number] => {
    const a = (deg * Math.PI) / 180;
    return [36 + r * Math.sin(a), 40 - r * Math.cos(a)];
  };
  const arc = (r: number, a0: number, a1: number) => {
    const [x0, y0] = polar(r, a0);
    const [x1, y1] = polar(r, a1);
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${Math.abs(a1 - a0) > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };

  const angle = angleFor(valueDb);
  const [ix0, iy0] = polar(7, angle);
  const [ix1, iy1] = polar(17, angle);
  const label = valueDb <= KNOB_MIN_DB ? '−∞' : `${valueDb > 0 ? '+' : ''}${valueDb % 1 === 0 ? valueDb : valueDb.toFixed(1)}`;

  return (
    <div
      className="flex flex-col items-center gap-1"
      style={{ opacity: disabled ? 0.45 : 1 }}
      title={disabled ? 'Potard désactivé : le gain est piloté par la normalisation d’écoute' : undefined}
    >
      <span
        className="text-[10px]"
        style={{ color: 'var(--text-soft)', letterSpacing: '0.18em' }}
      >
        LEVEL
      </span>
      <svg
        ref={svgRef}
        width={72}
        height={76}
        style={{ cursor: disabled ? 'default' : 'ns-resize', touchAction: 'none' }}
        onPointerDown={(e) => {
          if (disabled) return;
          (e.target as Element).setPointerCapture?.(e.pointerId);
          dragRef.current = { y: e.clientY, db: valueDb };
        }}
        onPointerMove={(e) => {
          const d = dragRef.current;
          if (!d || disabled) return;
          const step = e.shiftKey ? 0.25 : 1.2;
          apply(d.db - (e.clientY - d.y) * step);
        }}
        onPointerUp={() => {
          dragRef.current = null;
        }}
        onDoubleClick={() => apply(0)}
      >
        {/* Piste et valeur */}
        <path d={arc(28, -135, 135)} fill="none" stroke={colors.border} strokeWidth={5} strokeLinecap="round" />
        {angle > -135 && (
          <path d={arc(28, -135, angle)} fill="none" stroke="var(--accent-strong)" strokeWidth={5} strokeLinecap="round" />
        )}
        {/* Corps du potard */}
        <circle cx={36} cy={40} r={21} fill="var(--bg)" stroke={colors.border} />
        <circle cx={36} cy={40} r={21} fill="url(#knobFace)" />
        <defs>
          <radialGradient id="knobFace" cx="0.35" cy="0.3" r="1">
            <stop offset="0" stopColor="rgba(255,255,255,0.10)" />
            <stop offset="0.6" stopColor="rgba(0,0,0,0)" />
            <stop offset="1" stopColor="rgba(0,0,0,0.35)" />
          </radialGradient>
        </defs>
        {/* Repère */}
        <line x1={ix0} y1={iy0} x2={ix1} y2={iy1} stroke="var(--text)" strokeWidth={2.5} strokeLinecap="round" />
      </svg>
      <div className="flex items-center justify-between text-[10px] tabular-nums" style={{ width: 72 }}>
        <span style={{ color: 'var(--text-faint)' }}>−∞</span>
        <span style={{ color: valueDb > 0 ? 'var(--accent-strong)' : 'var(--text-soft)' }}>{label}</span>
        <span style={{ color: 'var(--text-faint)' }}>+24</span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Potard HPF (coupe-bas d'écoute) : 4 crans, Aucun / 80 / 100 / 120.  */
/* ------------------------------------------------------------------ */

/** Positions du potard HPF, en Hz (0 = aucun filtrage). */
const HPF_POSITIONS = [0, 80, 100, 120];

function HpfKnob({ valueHz, onChange }: { valueHz: number; onChange: (hz: number) => void }) {
  const n = HPF_POSITIONS.length;
  const idx = Math.max(0, HPF_POSITIONS.indexOf(valueHz));
  return (
    <Knob
      topLabel="HPF"
      topTitle="Coupe-bas d'écoute : retire le vent et les manipulations pendant l'audition (n'affecte ni le fichier ni l'export)"
      t={idx / (n - 1)}
      onT={(nt) => onChange(HPF_POSITIONS[Math.round(nt * (n - 1))])}
      dragSensitivity={1 / (n - 1) / 18}
      wheelStep={() => 1 / (n - 1)}
      resetT={0}
      ticks={n}
      bottom={
        <span
          className="text-[10px] tabular-nums"
          style={{ color: valueHz > 0 ? 'var(--accent-strong)' : 'var(--text-soft)' }}
        >
          {valueHz === 0 ? 'Aucun' : `${valueHz} Hz`}
        </span>
      }
    />
  );
}

/* ------------------------------------------------------------------ */
/* Normalisation d'écoute : sélecteur 3 positions + potard de cible.   */
/* ------------------------------------------------------------------ */

const NORM_MODES: { value: 'off' | 'dbfs' | 'lufs'; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'dbfs', label: 'dBFS' },
  { value: 'lufs', label: 'LUFS' },
];

const NORM_TARGET_MIN_DB = -36;
const NORM_TARGET_MAX_DB = 0;

function NormModeKnob({
  value,
  onChange,
}: {
  value: 'off' | 'dbfs' | 'lufs';
  onChange: (mode: 'off' | 'dbfs' | 'lufs') => void;
}) {
  const n = NORM_MODES.length;
  const idx = Math.max(0, NORM_MODES.findIndex((m) => m.value === value));
  return (
    <Knob
      topLabel="NORM"
      topTitle="Normalisation d'écoute : cale la région sélectionnée (ou le fichier entier) sur la cible pendant l'écoute — n'affecte ni le fichier ni l'export"
      t={idx / (n - 1)}
      onT={(nt) => onChange(NORM_MODES[Math.round(nt * (n - 1))].value)}
      dragSensitivity={1 / (n - 1) / 24}
      wheelStep={() => 1 / (n - 1)}
      resetT={0}
      ticks={n}
      bottom={
        <span
          className="text-[10px] tabular-nums"
          style={{ color: idx > 0 ? 'var(--accent-strong)' : 'var(--text-soft)' }}
        >
          {NORM_MODES[idx].label}
        </span>
      }
    />
  );
}

function NormTargetKnob({
  valueDb,
  onChange,
  mode,
}: {
  valueDb: number;
  onChange: (db: number) => void;
  mode: 'off' | 'dbfs' | 'lufs';
}) {
  const range = NORM_TARGET_MAX_DB - NORM_TARGET_MIN_DB;
  const clampDb = (db: number) =>
    Math.min(NORM_TARGET_MAX_DB, Math.max(NORM_TARGET_MIN_DB, Math.round(db * 2) / 2));
  return (
    <Knob
      topLabel="CIBLE"
      topTitle="Niveau cible de la normalisation d'écoute (dBFS ou LUFS selon le mode)"
      t={(valueDb - NORM_TARGET_MIN_DB) / range}
      onT={(nt) => onChange(clampDb(NORM_TARGET_MIN_DB + nt * range))}
      dragSensitivity={0.5 / range}
      wheelStep={(shift) => (shift ? 0.1 : 0.5) / range}
      resetT={((mode === 'lufs' ? -14 : -6) - NORM_TARGET_MIN_DB) / range}
      disabled={mode === 'off'}
      bottom={
        <span className="text-[10px] tabular-nums" style={{ color: 'var(--text-soft)' }}>
          {valueDb.toFixed(1).replace('.', ',')}
        </span>
      }
    />
  );
}

/* ------------------------------------------------------------------ */
/* Panneau complet : sortie sélectionnable + LED + potard.             */
/* ------------------------------------------------------------------ */

interface DeviceChoice {
  /** deviceId Chromium (enumerateDevices) ; '' pour le périphérique système. */
  id: string;
  /** Nom système (MMDevice via la commande Rust list_output_devices). */
  name: string;
  /** Voies de sortie, pour l'affichage « 1-2 out ». */
  channels: number;
  /** False si Chromium n'a pas exposé de deviceId (permission refusée). */
  selectable: boolean;
}

export default function OutputPanel({
  monitorDb,
  onMonitorChange,
  monitorHighPassHz,
  onMonitorHighPassChange,
  monitorNorm,
  onMonitorNormChange,
  monitorNormTargetDb,
  onMonitorNormTargetChange,
  normGainDb,
  normOnRegion,
  monitorDisabled,
  outputDeviceId,
  onOutputDeviceChange,
  sinkError,
  floating,
  peakDbfs,
  lufsI,
}: OutputPanelProps) {
  const [open, setOpen] = useState(false);
  const [devices, setDevices] = useState<DeviceChoice[]>([]);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const listDevices = useCallback(async () => {
    // Chromium ne révèle ni libellés ni deviceIds sans permission micro
    // (sinon deviceId vide : la sélection serait inopérante). L'app accorde
    // elle-même l'autorisation (on_permission_request côté Rust), donc
    // getUserMedia se résout sans invite ; le délai ne sert qu'au cas où.
    const gump = navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((stream) => {
        stream.getTracks().forEach((t) => t.stop());
        return true;
      })
      .catch(() => false);
    const granted = await Promise.race([
      gump,
      new Promise<undefined>((r) => setTimeout(() => r(undefined), 8000)),
    ]);
    if (granted === undefined) {
      // Invite encore en attente : on rafraîchira la liste quand l'utilisateur
      // aura répondu.
      void gump.then((ok) => {
        if (ok) void listDevices();
      });
    }
    // Les noms complets viennent de MMDevice (Rust), associés par index aux
    // deviceIds de enumerateDevices. Chromium liste d'abord des entrées
    // virtuelles ('default', 'communications') : on les écarte pour aligner
    // les périphériques physiques avec l'énumération cpal.
    let rustNames: { name: string; maxOutputChannels: number }[] = [];
    try {
      rustNames = await invoke<{ name: string; maxOutputChannels: number }[]>('list_output_devices');
    } catch {
      // Frontal indisponible : libellés génériques.
    }
    const chromium = await navigator.mediaDevices.enumerateDevices();
    const outputs = chromium.filter((d) => d.kind === 'audiooutput');
    const physical = outputs.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications');
    const rows = physical.length > 0 ? physical : outputs;
    const list: DeviceChoice[] = [{ id: '', name: 'Périphérique système', channels: 0, selectable: true }];
    rows.forEach((d, i) => {
      const info = rustNames.length === rows.length ? rustNames[i] : undefined;
      list.push({
        id: d.deviceId,
        name: info?.name || d.label || `Périphérique de sortie ${i + 1}`,
        channels: info?.maxOutputChannels ?? 0,
        selectable: d.deviceId !== '',
      });
    });
    setDevices(list);
  }, []);

  const select = useCallback(
    (id: string) => {
      onOutputDeviceChange(id);
      setOpen(false);
    },
    [onOutputDeviceChange],
  );

  // Chargement initial : pour afficher le nom du périphérique courant dans
  // l'en-tête du panneau, même menu fermé.
  useEffect(() => {
    void listDevices();
  }, [listDevices]);

  const selected = devices.find(
    (d) => d.selectable && (d.id ? d.id === outputDeviceId : outputDeviceId === ''),
  );
  const headerLabel = selected
    ? selected.name.replace(/\s*\([^)]*\)\s*$/, '').trim() || selected.name
    : 'Haut-parleur';

  // Palette flottante : repli et position mémorisés.
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('herbier.rackCollapsed') === '1');
  // Rack encastré : déplié tant que la souris le survole.
  const [hovered, setHovered] = useState(false);
  const [pos, setPos] = useState<{ x: number; y: number }>(() => {
    try {
      const p = JSON.parse(localStorage.getItem('herbier.rackPos') ?? 'null');
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return p;
    } catch {
      // Position absente ou corrompue : défaut ci-dessous.
    }
    return { x: Math.max(8, window.innerWidth - 720), y: 60 };
  });
  const dragRef = useRef<{ px: number; py: number; x: number; y: number } | null>(null);

  const onGripDown = (e: ReactPointerEvent<HTMLSpanElement>) => {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    dragRef.current = { px: e.clientX, py: e.clientY, x: pos.x, y: pos.y };
  };
  const onGripMove = (e: ReactPointerEvent<HTMLSpanElement>) => {
    const d = dragRef.current;
    if (!d) return;
    setPos({
      x: Math.min(Math.max(0, d.x + e.clientX - d.px), Math.max(0, window.innerWidth - 80)),
      y: Math.min(Math.max(0, d.y + e.clientY - d.py), Math.max(0, window.innerHeight - 40)),
    });
  };
  const onGripUp = () => {
    dragRef.current = null;
    setPos((p) => {
      localStorage.setItem('herbier.rackPos', JSON.stringify(p));
      return p;
    });
  };
  const toggleCollapsed = () =>
    setCollapsed((c) => {
      localStorage.setItem('herbier.rackCollapsed', c ? '0' : '1');
      return !c;
    });

  useEffect(() => {
    if (!open) return;
    void listDevices();
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open, listDevices]);

  const divider = (
    <div style={{ width: 1, alignSelf: 'stretch', background: 'var(--border)' }} />
  );

  const levelsBlock = (
    <div className="text-[11px] leading-relaxed" style={{ whiteSpace: 'nowrap' }}>
      <div>
        <span style={{ color: 'var(--text-faint)' }}>Peak </span>
        <span className="tabular-nums">{peakDbfs != null ? `${peakDbfs.toFixed(1)} dBFS` : '…'}</span>
      </div>
      <div>
        <span style={{ color: 'var(--text-faint)' }}>LUFS-I </span>
        <span className="tabular-nums">{lufsI != null ? `${lufsI.toFixed(1)} LUFS` : '…'}</span>
      </div>
    </div>
  );

  // Corps du rack, en ligne : HPF à gauche, normalisation au centre, volume à
  // droite (les vu-mètres, eux, restent à côté de la forme d'onde).
  const knobRow = (
    <>
      <HpfKnob valueHz={monitorHighPassHz} onChange={onMonitorHighPassChange} />
      {divider}
      <div className="flex flex-col items-center gap-1">
        <div className="flex items-start gap-2">
          <NormModeKnob value={monitorNorm} onChange={onMonitorNormChange} />
          <NormTargetKnob valueDb={monitorNormTargetDb} onChange={onMonitorNormTargetChange} mode={monitorNorm} />
        </div>
        {monitorNorm !== 'off' && (
          <span
            className="text-[10px] tabular-nums"
            style={{ color: normGainDb != null ? 'var(--accent-strong)' : 'var(--text-faint)' }}
            title={
              normOnRegion
                ? 'Gain de normalisation appliqué à la région sélectionnée'
                : 'Gain de normalisation appliqué au fichier entier'
            }
          >
            {normGainDb != null
              ? `Gain ${normGainDb > 0 ? '+' : ''}${normGainDb.toFixed(1).replace('.', ',')} dB`
              : 'Mesure…'}
          </span>
        )}
      </div>
      {divider}
      <LevelKnob valueDb={monitorDb} onChange={onMonitorChange} disabled={monitorDisabled} />
    </>
  );

  const deviceButton = (
    <button
      className="text-[11px]"
      onClick={() => setOpen((o) => !o)}
      title={selected ? selected.name : 'Choisir le périphérique de sortie'}
      style={{
        padding: '4px 8px',
        background: 'transparent',
        border: 'none',
        color: AMBER,
        letterSpacing: '0.06em',
        cursor: 'pointer',
        textAlign: 'center',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        maxWidth: 120,
      }}
    >
      {headerLabel} ▾
    </button>
  );

  const sinkErrorBlock = sinkError ? (
    <div className="text-[10px]" style={{ color: 'var(--danger)', maxWidth: 220, lineHeight: 1.3 }}>
      {sinkError}
    </div>
  ) : null;

  const deviceMenu = open ? (
    <div
      className="text-xs"
      style={{
        position: 'absolute',
        top: '100%',
        left: 0,
        minWidth: 260,
        zIndex: 90,
        maxHeight: 260,
        overflowY: 'auto',
        padding: 4,
        background: 'var(--bg-elev)',
        border: '1px solid var(--border)',
        borderRadius: 6,
        boxShadow: '0 6px 18px rgba(0,0,0,0.35)',
      }}
    >
      <div className="text-[10px]" style={{ color: 'var(--text-faint)', padding: '2px 8px 6px' }}>
        Périphérique audio
      </div>
      {!devices.some((d) => d.selectable && d.id !== '') && (
        <div className="text-[10px]" style={{ color: 'var(--text-faint)', padding: '0 8px 6px' }}>
          Noms de périphériques indisponibles : seul le périphérique système est routable.
        </div>
      )}
      {devices.map((d) => {
        const active = d.selectable && (d.id ? d.id === outputDeviceId : outputDeviceId === '');
        const suffix = d.channels > 1 ? ` (1-${d.channels} out)` : '';
        return (
          <button
            key={d.id || 'default'}
            onClick={() => d.selectable && select(d.id)}
            title={d.name}
            disabled={!d.selectable}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              width: '100%',
              textAlign: 'left',
              padding: '5px 8px',
              background: active ? 'color-mix(in srgb, var(--accent-strong) 18%, transparent)' : 'transparent',
              color: active ? 'var(--accent-strong)' : d.selectable ? 'var(--text-soft)' : 'var(--text-faint)',
              border: 'none',
              borderRadius: 4,
              cursor: d.selectable ? 'pointer' : 'default',
              overflowWrap: 'anywhere',
            }}
          >
            <span style={{ flex: 1 }}>
              {d.name}
              {suffix}
            </span>
            {active && <span aria-hidden>✓</span>}
          </button>
        );
      })}
    </div>
  ) : null;

  // Palette flottante : bande horizontale fixée à l'écran, déplaçable par la
  // poignée, repliable sur sa seule barre de titre.
  if (floating) {
    return (
      <div
        style={{
          position: 'fixed',
          left: pos.x,
          top: pos.y,
          zIndex: 80,
          border: '1px solid var(--border)',
          borderRadius: 6,
          background: 'var(--bg)',
          boxShadow: '0 10px 30px rgba(0,0,0,0.4)',
        }}
      >
        <div
          className="flex items-center gap-2 px-1 py-1"
          style={{ background: 'var(--bg-elev)', borderBottom: '1px solid var(--border)', borderRadius: '6px 6px 0 0' }}
        >
          <span
            onPointerDown={onGripDown}
            onPointerMove={onGripMove}
            onPointerUp={onGripUp}
            title="Déplacer le rack"
            style={{ cursor: 'grab', padding: '4px 7px', color: 'var(--text-faint)', userSelect: 'none', touchAction: 'none' }}
          >
            ⠿
          </span>
          <div ref={wrapRef} style={{ position: 'relative', display: 'flex' }}>
            {deviceButton}
            {deviceMenu}
          </div>
          {sinkErrorBlock}
          <button
            onClick={toggleCollapsed}
            title={collapsed ? 'Déplier le rack' : 'Replier le rack'}
            style={{ marginLeft: 'auto', padding: '4px 8px', background: 'transparent', border: 'none', color: 'var(--text-faint)', cursor: 'pointer', fontSize: 11 }}
          >
            {collapsed ? '▸' : '▾'}
          </button>
        </div>
        {!collapsed && (
          <div className="flex items-center gap-3 px-3 py-2">
            {knobRow}
            {divider}
            {levelsBlock}
          </div>
        )}
      </div>
    );
  }

  // Rack encastré au-dessus de la zone catalogue : une bande repliée compacte
  // (réglages courants en clair), dépliée en panneau au survol — le panneau
  // est ancré au bord droit et déborde vers la gauche sur la zone centrale ;
  // la souris qui quitte la bande ou le panneau le replie.
  const hpfLabel = monitorHighPassHz > 0 ? `${monitorHighPassHz} Hz` : 'Aucun';
  const normLabel = monitorNorm === 'off' ? 'Off' : monitorNorm === 'dbfs' ? 'dBFS' : 'LUFS';
  const volLabel = monitorDb <= -72 ? '−∞' : `${monitorDb > 0 ? '+' : ''}${monitorDb} dB`;

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{ position: 'relative', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--bg)' }}
    >
      <div className="flex items-center gap-2 px-2 py-1.5 text-[10px]" style={{ whiteSpace: 'nowrap' }}>
        <div ref={wrapRef} style={{ position: 'relative', display: 'flex' }}>
          {deviceButton}
          {deviceMenu}
        </div>
        {sinkErrorBlock}
        <span style={{ color: 'var(--text-faint)' }}>
          HPF <span style={{ color: 'var(--text-soft)' }}>{hpfLabel}</span>
        </span>
        <span style={{ color: 'var(--text-faint)' }}>
          NORM <span style={{ color: 'var(--text-soft)' }}>{normLabel}</span>
        </span>
        <span style={{ color: 'var(--text-faint)' }}>
          VOL <span className="tabular-nums" style={{ color: 'var(--text-soft)' }}>{volLabel}</span>
        </span>
        <span
          className="ml-auto"
          title="Survolez le rack pour le déplier"
          style={{ color: 'var(--text-faint)', cursor: 'default' }}
        >
          ▾
        </span>
      </div>
      {hovered && (
        <div
          className="flex items-center gap-3 px-3 py-2"
          style={{
            position: 'absolute',
            top: '100%',
            right: 0,
            width: 'max-content',
            zIndex: 70,
            border: '1px solid var(--border)',
            borderRadius: 6,
            background: 'var(--bg)',
            boxShadow: '0 10px 30px rgba(0,0,0,0.4)',
          }}
        >
          {knobRow}
          {divider}
          {levelsBlock}
        </div>
      )}
    </div>
  );
}
