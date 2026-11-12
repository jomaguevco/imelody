import { useMemo } from 'react';
import { qrMatrix } from '../qr';

/** Un código QR nítido (SVG, un solo trazado), negro sobre blanco con su margen: lo leen todas las cámaras. */
export function QrCode({ text, size = 200 }: { text: string; size?: number }) {
  const { n, d } = useMemo(() => {
    const m = qrMatrix(text);
    let path = '';
    m.forEach((row, y) => row.forEach((on, x) => on && (path += `M${x + 4} ${y + 4}h1v1h-1z`)));
    return { n: m.length + 8, d: path };
  }, [text]);
  return (
    <svg viewBox={`0 0 ${n} ${n}`} width={size} height={size} shapeRendering="crispEdges" role="img" aria-label={text}>
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#0c0a09" />
    </svg>
  );
}
