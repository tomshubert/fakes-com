// The Scam Meter: a half-circle gauge with three zones (Looks OK, Be careful, Likely scam) and a needle at
// the checker's risk score (0-100). No number is shown: the zone is the message. Returns an SVG string.
// The same drawing is copied into assets/check.js (the free checker) and rendered as images for Gmail
// (office/addin/gauge/<n>.png, tools/office-addin/make-gauges.py).
export function gaugeSvg(risk, opts = {}) {
  const v = Math.max(0, Math.min(100, Number(risk) || 0));
  const cx = 110, cy = 118, r = 84, w = 20;
  const pt = (t, rad) => { const a = Math.PI * (1 - t); return [cx + rad * Math.cos(a), cy - rad * Math.sin(a)]; };
  const arc = (t0, t1, color) => {
    const [x0, y0] = pt(t0, r), [x1, y1] = pt(t1, r);
    return `<path d="M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}" fill="none" stroke="${color}" stroke-width="${w}"/>`;
  };
  const [nx, ny] = pt(v / 100, r - 6);
  const ink = opts.ink || "currentColor";
  const hi = opts.high || "Likely scam";
  const zone = v >= 67 ? hi : v >= 34 ? "Be careful" : "Looks OK";
  return `<svg viewBox="0 0 220 142" width="${opts.width || 220}" role="img" aria-label="Scam Meter: ${zone}" xmlns="http://www.w3.org/2000/svg" style="display:block;max-width:100%;height:auto">
  ${arc(0, 0.33, "#1d8a5b")}${arc(0.335, 0.665, "#e0a106")}${arc(0.67, 1, "#c8371c")}
  <line x1="${cx}" y1="${cy}" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" stroke="${ink}" stroke-width="5" stroke-linecap="round"/>
  <circle cx="${cx}" cy="${cy}" r="9" fill="${ink}"/>
  <text x="18" y="139" font-size="11" font-family="Segoe UI,system-ui,sans-serif" fill="${ink}" opacity=".75">Looks OK</text>
  <text x="${cx}" y="12" font-size="11" text-anchor="middle" font-family="Segoe UI,system-ui,sans-serif" fill="${ink}" opacity=".75">Be careful</text>
  <text x="202" y="139" font-size="11" text-anchor="end" font-family="Segoe UI,system-ui,sans-serif" fill="${ink}" opacity=".75">${hi}</text>
</svg>`;
}
