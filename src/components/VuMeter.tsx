import { useEffect, useRef } from 'react';

const MIN_DB = -48;
const MAX_DB = 6;
const BAR_WIDTH = 20;
const BAR_GAP = 2;

interface VuMeterProps {
  /** Un analyseur par voie de la source ; chaque voie a sa barre. */
  analysers: AnalyserNode[];
  theme: 'dark' | 'light';
}

function readColors() {
  const style = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    border: v('--border', '#2f372f'),
    green: v('--ok', '#a5c99a'),
    amber: '#d9c08f',
    red: v('--danger', '#d99a8f'),
    peak: v('--text-faint', '#7a8478'),
  };
}

/**
 * Vu-mètre vertical du niveau d'écoute (après le potar de volume), une barre
 * par voie de la source. Graduation de -48 à +6 dBFS ; l'amplification au-delà
 * de 0 dB s'affiche dans la zone rouge. Marqueur de crête avec retention.
 */
export default function VuMeter({ analysers, theme }: VuMeterProps) {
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

  const width = Math.max(BAR_WIDTH, analysers.length * (BAR_WIDTH + BAR_GAP) - BAR_GAP);
  return <canvas ref={canvasRef} style={{ width, height: 180 }} aria-label="Vu-mètre" />;
}
