import { useEffect, useId, useRef, type ReactNode } from 'react';

/* Géométrie du potard (taille réduite, arc de 270°, comme HPF/NORM/CIBLE). */
const CX = 26;
const CY = 28;
const TRACK_R = 19;
const BODY_R = 14;

const polar = (r: number, deg: number): [number, number] => {
  const a = (deg * Math.PI) / 180;
  return [CX + r * Math.sin(a), CY - r * Math.cos(a)];
};

const arcPath = (r: number, a0: number, a1: number): string => {
  const [x0, y0] = polar(r, a0);
  const [x1, y1] = polar(r, a1);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${Math.abs(a1 - a0) > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};

interface KnobProps {
  /** Étiquette au-dessus du potard. */
  topLabel: string;
  /** Info-bulle de l'étiquette. */
  topTitle?: string;
  /** Position de l'aiguille, de 0 (butée gauche) à 1 (butée droite). */
  t: number;
  /** Appelé avec la nouvelle position (0..1) à la molette, au glisser et au double-clic. */
  onT: (t: number) => void;
  /** Fraction de course par pixel de glissement vertical. */
  dragSensitivity: number;
  /** Fraction de course par cran de molette. */
  wheelStep: (shift: boolean) => number;
  /** Position restaurée au double-clic (absent : double-clic sans effet). */
  resetT?: number;
  /** Nombre de crans dessinés sur la piste (absent : piste continue). */
  ticks?: number;
  /** Contenu affiché sous le potard (valeur courante). */
  bottom: ReactNode;
  /** Désactive les interactions et grise le potard. */
  disabled?: boolean;
}

/**
 * Potard rotatif générique : glisser vertical, molette (Maj = pas fin) et
 * double-clic de réinitialisation. Le composant travaille en position
 * normalisée (0..1) ; l'appelant convertit vers sa propre unité.
 */
export default function Knob({
  topLabel,
  topTitle,
  t,
  onT,
  dragSensitivity,
  wheelStep,
  resetT,
  ticks,
  bottom,
  disabled = false,
}: KnobProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<{ y: number; t: number } | null>(null);
  const gradientId = useId().replace(/[^a-zA-Z0-9]/g, '');

  const style = getComputedStyle(document.documentElement);
  const border = style.getPropertyValue('--border').trim() || '#2f372f';
  const faint = style.getPropertyValue('--text-faint').trim() || '#7a8478';

  const clamped = Math.min(1, Math.max(0, t));
  const angle = -135 + clamped * 270;

  useEffect(() => {
    const el = svgRef.current;
    if (!el || disabled) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      onT(Math.min(1, Math.max(0, clamped + (e.deltaY < 0 ? 1 : -1) * wheelStep(e.shiftKey))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [clamped, onT, wheelStep, disabled]);

  return (
    <div className="flex flex-col items-center gap-1" style={{ opacity: disabled ? 0.45 : 1 }}>
      <span
        className="text-[10px]"
        style={{ color: 'var(--text-soft)', letterSpacing: '0.18em' }}
        title={topTitle}
      >
        {topLabel}
      </span>
      <svg
        ref={svgRef}
        width={52}
        height={56}
        style={{ cursor: disabled ? 'default' : 'ns-resize', touchAction: 'none' }}
        onPointerDown={(e) => {
          if (disabled) return;
          (e.target as Element).setPointerCapture?.(e.pointerId);
          dragRef.current = { y: e.clientY, t: clamped };
        }}
        onPointerMove={(e) => {
          const d = dragRef.current;
          if (!d || disabled) return;
          onT(Math.min(1, Math.max(0, d.t + (d.y - e.clientY) * dragSensitivity)));
        }}
        onPointerUp={() => {
          dragRef.current = null;
        }}
        onDoubleClick={() => {
          if (!disabled && resetT != null) onT(resetT);
        }}
      >
        {/* Piste, arc actif et crans éventuels */}
        <path d={arcPath(TRACK_R, -135, 135)} fill="none" stroke={border} strokeWidth={4} strokeLinecap="round" />
        {angle > -135 && (
          <path
            d={arcPath(TRACK_R, -135, angle)}
            fill="none"
            stroke="var(--accent-strong)"
            strokeWidth={4}
            strokeLinecap="round"
          />
        )}
        {ticks != null &&
          Array.from({ length: ticks }, (_, i) => {
            const [tx, ty] = polar(TRACK_R, -135 + (i / (ticks - 1)) * 270);
            const active = i / (ticks - 1) <= clamped + 1e-6;
            return <circle key={i} cx={tx} cy={ty} r={1.6} fill={active ? 'var(--accent-strong)' : faint} />;
          })}
        {/* Corps du potard */}
        <circle cx={CX} cy={CY} r={BODY_R} fill="var(--bg)" stroke={border} />
        <circle cx={CX} cy={CY} r={BODY_R} fill={`url(#${gradientId})`} />
        <defs>
          <radialGradient id={gradientId} cx="0.35" cy="0.3" r="1">
            <stop offset="0" stopColor="rgba(255,255,255,0.10)" />
            <stop offset="0.6" stopColor="rgba(0,0,0,0)" />
            <stop offset="1" stopColor="rgba(0,0,0,0.35)" />
          </radialGradient>
        </defs>
        {/* Repère */}
        {(() => {
          const [ix0, iy0] = polar(5, angle);
          const [ix1, iy1] = polar(12, angle);
          return <line x1={ix0} y1={iy0} x2={ix1} y2={iy1} stroke="var(--text)" strokeWidth={2} strokeLinecap="round" />;
        })()}
      </svg>
      {bottom}
    </div>
  );
}
