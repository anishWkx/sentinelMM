import React, { useId, useState } from 'react';

export interface SeriesPoint {
  readonly x: number;
  readonly y: number;
}

interface PrecisionChartProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly series: readonly SeriesPoint[];
  readonly strokeColor?: string;
  readonly zeroLine?: boolean;
  readonly formatValue?: (val: number) => string;
  readonly height?: number;
}

export const PrecisionChart: React.FC<PrecisionChartProps> = ({
  title,
  subtitle,
  series,
  strokeColor = '#D5BD96',
  zeroLine = true,
  formatValue = (v) => v.toFixed(2),
  height = 220,
}) => {
  const gradId = useId();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const width = 640;
  const padL = 64;
  const padR = 16;
  const padT = 18;
  const padB = 26;

  if (series.length === 0) {
    return (
      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">{title}</h3>
          {subtitle !== undefined && <span className="editorial-label">{subtitle}</span>}
        </div>
        <div className="tabular" style={{ color: 'var(--text-secondary)', padding: '32px 0' }}>
          No observations recorded.
        </div>
      </div>
    );
  }

  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const pt of series) {
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  if (zeroLine) {
    minY = Math.min(minY, 0);
    maxY = Math.max(maxY, 0);
  }
  if (Math.abs(maxY - minY) < 1e-9) {
    minY -= 1;
    maxY += 1;
  }

  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const minX = series[0]!.x;
  const maxX = Math.max(minX + 1, series[series.length - 1]!.x);

  const toSvgX = (x: number) => padL + ((x - minX) / (maxX - minX)) * plotW;
  const toSvgY = (y: number) => padT + ((maxY - y) / (maxY - minY)) * plotH;

  const coords = series.map((pt) => ({
    sx: toSvgX(pt.x),
    sy: toSvgY(pt.y),
    pt,
  }));

  const polylinePoints = coords.map((c) => `${c.sx.toFixed(1)},${c.sy.toFixed(1)}`).join(' ');
  const firstCoord = coords[0]!;
  const lastCoord = coords[coords.length - 1]!;
  const baselineY = padT + plotH;
  const areaPoints = `${firstCoord.sx.toFixed(1)},${baselineY} ${polylinePoints} ${lastCoord.sx.toFixed(1)},${baselineY}`;

  const activeCoord =
    hoverIdx !== null && coords[hoverIdx] !== undefined ? coords[hoverIdx]! : lastCoord;
  const zeroY = toSvgY(0);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * width;
    const clampedRatio = Math.max(0, Math.min(1, (svgX - padL) / plotW));
    const idx = Math.round(clampedRatio * (coords.length - 1));
    setHoverIdx(idx);
  };

  return (
    <div className="panel">
      <div className="panel-header">
        <div>
          <h3 className="panel-title">{title}</h3>
          {subtitle !== undefined && (
            <div className="editorial-label" style={{ marginTop: 3 }}>
              {subtitle}
            </div>
          )}
        </div>
        <div className="tabular" style={{ fontSize: 12.5, color: strokeColor }}>
          Step {activeCoord.pt.x}: {formatValue(activeCoord.pt.y)}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 'auto', display: 'block', cursor: 'crosshair' }}
        role="img"
        aria-label={title}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.18" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0.0" />
          </linearGradient>
        </defs>

        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const val = maxY - t * (maxY - minY);
          const y = padT + t * plotH;
          return (
            <g key={t}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="rgba(213, 189, 150, 0.08)"
                strokeDasharray="2 3"
                strokeWidth="1"
              />
              <text
                x={padL - 8}
                y={y + 3.5}
                textAnchor="end"
                fill="#B49A99"
                fontSize="10"
                fontFamily="IBM Plex Mono, monospace"
              >
                {formatValue(val)}
              </text>
            </g>
          );
        })}

        {zeroLine && zeroY >= padT && zeroY <= padT + plotH && (
          <line
            x1={padL}
            y1={zeroY}
            x2={width - padR}
            y2={zeroY}
            stroke="rgba(158, 106, 112, 0.48)"
            strokeDasharray="4 3"
            strokeWidth="1"
          />
        )}

        <polygon fill={`url(#${gradId})`} points={areaPoints} />

        <polyline
          fill="none"
          stroke={strokeColor}
          strokeWidth="1.9"
          strokeLinejoin="round"
          points={polylinePoints}
        />

        {/* Hover crosshair */}
        <line
          x1={activeCoord.sx}
          y1={padT}
          x2={activeCoord.sx}
          y2={baselineY}
          stroke="rgba(213, 189, 150, 0.28)"
          strokeDasharray="2 2"
          strokeWidth="1"
        />

        <circle
          cx={activeCoord.sx}
          cy={activeCoord.sy}
          r="3.8"
          fill="#201719"
          stroke={strokeColor}
          strokeWidth="2"
        />

        <text
          x={padL}
          y={height - 6}
          fill="#B49A99"
          fontSize="10"
          fontFamily="IBM Plex Mono, monospace"
        >
          Step {minX}
        </text>
        <text
          x={width - padR}
          y={height - 6}
          textAnchor="end"
          fill="#B49A99"
          fontSize="10"
          fontFamily="IBM Plex Mono, monospace"
        >
          Step {maxX}
        </text>
      </svg>
    </div>
  );
};
