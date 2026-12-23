/**
 * Hand-drawn art made by code: every frame is a function of a seed and time.
 * Styles follow traditional techniques (engraving, paper cut-out, sumi-e ink, risograph),
 * in the spirit of illodev/drawn-by-code (MIT). Original drawing code, no assets.
 */

export type ArtStyle = "engraving" | "paper" | "sumi" | "riso";
export const ART_STYLES: { id: ArtStyle; label: string }[] = [
  { id: "engraving", label: "Engraving" },
  { id: "paper", label: "Paper cut-out" },
  { id: "sumi", label: "Sumi-e ink" },
  { id: "riso", label: "Risograph" },
];

type Ctx = CanvasRenderingContext2D;
type Pt = [number, number];

export function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ease = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

/** A mountain ridge by midpoint displacement, as points across the full width. */
function ridge(w: number, baseY: number, rough: number, rnd: () => number, steps = 6): Pt[] {
  let pts: Pt[] = [
    [0, baseY + (rnd() - 0.5) * rough],
    [w, baseY + (rnd() - 0.5) * rough],
  ];
  let amp = rough;
  for (let s = 0; s < steps; s++) {
    const next: Pt[] = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      next.push([(x0 + x1) / 2, (y0 + y1) / 2 + (rnd() - 0.5) * amp], pts[i]);
    }
    pts = next;
    amp *= 0.55;
  }
  return pts;
}

function ridgePath(ctx: Ctx, pts: Pt[], bottom: number) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], bottom);
  for (const [x, y] of pts) ctx.lineTo(x, y);
  ctx.lineTo(pts[pts.length - 1][0], bottom);
  ctx.closePath();
}

function strokeRidge(ctx: Ctx, pts: Pt[], upto = 1) {
  const n = Math.max(2, Math.floor(pts.length * upto));
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < n; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();
}

/** Diagonal engraving hatch clipped to the current path. */
function hatch(ctx: Ctx, w: number, h: number, gap: number, angle: number, amount: number) {
  const lines = Math.ceil((w + h) / gap);
  const shown = Math.floor(lines * amount);
  const dx = Math.cos(angle) * (w + h);
  const dy = Math.sin(angle) * (w + h);
  ctx.beginPath();
  for (let i = 0; i < shown; i++) {
    const o = -h + i * gap + Math.sin(i * 12.9898 + gap * 78.233) * gap * 0.15; // fixed per line: no flicker
    ctx.moveTo(o, 0);
    ctx.lineTo(o + dx, dy);
  }
  ctx.stroke();
}

function seal(ctx: Ctx, x: number, y: number, size: number, letter: string, color: string, paper: string) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.92;
  ctx.fillRect(x, y, size, size);
  ctx.globalAlpha = 1;
  ctx.fillStyle = paper;
  ctx.font = `600 ${Math.round(size * 0.62)}px Georgia, "Times New Roman", serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(letter, x + size / 2, y + size / 2 + size * 0.04);
  ctx.restore();
}

function grain(ctx: Ctx, w: number, h: number, rnd: () => number, color: string, count: number, alpha: number) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha;
  for (let i = 0; i < count; i++) ctx.fillRect(rnd() * w, rnd() * h, 1, 1);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Profile portraits
// ---------------------------------------------------------------------------

export interface PortraitInput {
  style: ArtStyle;
  seed: number;
  initial: string;
  /** 0→1 drawing-in progress */
  t: number;
  /** seconds, for gentle motion after drawing in */
  time: number;
}

export function drawPortrait(ctx: Ctx, w: number, h: number, p: PortraitInput) {
  ({ engraving, paper, sumi, riso })[p.style](ctx, w, h, p);
}

function engraving(ctx: Ctx, w: number, h: number, { seed, initial, t, time }: PortraitInput) {
  const rnd = rng(seed);
  const paperC = "#efe6d2";
  const ink = "#201b16";
  const sunC = "#cf4a2c";
  ctx.fillStyle = paperC;
  ctx.fillRect(0, 0, w, h);

  const horizon = h * (0.58 + rnd() * 0.08);
  const sx = w * (0.28 + rnd() * 0.44);
  const sy = h * (0.3 + rnd() * 0.08) + Math.sin(time * 0.4) * 2;
  const sr = Math.min(w, h) * (0.13 + rnd() * 0.05);

  // sun with engraved rings
  ctx.fillStyle = sunC;
  ctx.beginPath();
  ctx.arc(sx, sy, sr * ease(t * 2), 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 0.7;
  const rings = Math.floor(9 * ease(t * 1.5));
  for (let i = 0; i < rings; i++) {
    ctx.globalAlpha = 0.55 - i * 0.05;
    ctx.beginPath();
    ctx.arc(sx, sy, sr + 5 + i * 5.5, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // ridges, back to front, each hatched
  const layers = 3;
  for (let l = 0; l < layers; l++) {
    const base = horizon - (layers - l) * h * 0.07;
    const pts = ridge(w, base, h * (0.35 - l * 0.08), rnd);
    const lt = clamp01(t * 1.6 - l * 0.25);
    ctx.save();
    ridgePath(ctx, pts, horizon + 1);
    ctx.fillStyle = paperC;
    ctx.fill();
    ctx.clip();
    ctx.strokeStyle = ink;
    ctx.lineWidth = 0.6 + l * 0.15;
    ctx.globalAlpha = 0.75;
    hatch(ctx, w, h, 6 - l * 1.4, Math.PI * (0.3 + l * 0.04), ease(lt));
    ctx.restore();
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1.3;
    strokeRidge(ctx, pts, ease(lt));
  }

  // water: engraved horizontal strokes, wider apart toward the viewer
  ctx.strokeStyle = ink;
  ctx.lineWidth = 0.8;
  let y = horizon + 3;
  let gap = 3;
  const wt = ease(t * 1.3 - 0.3);
  while (y < h) {
    let x = rnd() * 20;
    while (x < w) {
      const len = 10 + rnd() * 50;
      const wob = Math.sin(time * 0.8 + y * 0.3 + x * 0.02) * 0.8;
      if (x < w * wt) {
        ctx.beginPath();
        ctx.moveTo(x, y + wob);
        ctx.lineTo(Math.min(w, x + len), y + wob);
        ctx.stroke();
      }
      x += len + 4 + rnd() * 12;
    }
    y += gap;
    gap *= 1.16;
  }
  // reflection of the sun
  ctx.fillStyle = sunC;
  ctx.globalAlpha = 0.5 * wt;
  for (let i = 0; i < 6; i++) ctx.fillRect(sx - sr * (0.8 - i * 0.12), horizon + 6 + i * 7, sr * 2 * (0.8 - i * 0.12), 1.6);
  ctx.globalAlpha = 1;

  if (t > 0.6) seal(ctx, w - 34, h - 34, 22, initial, sunC, paperC);
}

const PAPER_PALETTES = [
  ["#f4ead7", "#e8b04b", "#d9653b", "#2f6f6a", "#1d3b3a"],
  ["#f1e9dc", "#f2c14e", "#e07a5f", "#3d5a80", "#293241"],
  ["#efe7da", "#c9b79c", "#b5838d", "#6d6875", "#2d2a32"],
  ["#f6efe3", "#f7b267", "#f25c54", "#4a7c59", "#1f2d24"],
];

function paper(ctx: Ctx, w: number, h: number, { seed, initial, t, time }: PortraitInput) {
  const rnd = rng(seed);
  const pal = PAPER_PALETTES[seed % PAPER_PALETTES.length];
  ctx.fillStyle = pal[0];
  ctx.fillRect(0, 0, w, h);
  grain(ctx, w, h, rnd, "#000", 900, 0.05);

  const sx = w * (0.25 + rnd() * 0.5);
  const sy = h * (0.3 + rnd() * 0.1);
  const sr = Math.min(w, h) * 0.16;
  ctx.save();
  ctx.shadowColor = "rgba(40,20,10,0.25)";
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 3;
  ctx.fillStyle = pal[1];
  ctx.beginPath();
  ctx.arc(sx, sy + (1 - ease(t * 1.4)) * h * 0.5, sr, 0, Math.PI * 2);
  ctx.fill();

  for (let l = 0; l < 4; l++) {
    const lt = ease(t * 1.5 - l * 0.15);
    const base = h * (0.5 + l * 0.12);
    const pts = ridge(w, base, h * (0.25 - l * 0.04), rnd, 5);
    // torn-paper edge
    const torn = pts.map(([x, y]): Pt => [x, y + (rnd() - 0.5) * 2]);
    ctx.save();
    ctx.translate(Math.sin(time * 0.5 + l) * 0.6, (1 - lt) * h * 0.6);
    ctx.shadowOffsetY = 3 + l;
    ctx.fillStyle = pal[Math.min(4, 1 + l)];
    ridgePath(ctx, torn, h + 10);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
  if (t > 0.6) seal(ctx, w - 34, h - 34, 22, initial, pal[0], pal[4]);
}

function sumi(ctx: Ctx, w: number, h: number, { seed, initial, t, time }: PortraitInput) {
  const rnd = rng(seed);
  const paperC = "#f2ece0";
  ctx.fillStyle = paperC;
  ctx.fillRect(0, 0, w, h);
  grain(ctx, w, h, rnd, "#7a6a55", 1400, 0.08);

  // ink-wash mountains
  for (let l = 0; l < 3; l++) {
    const lt = ease(t * 1.4 - l * 0.2);
    const pts = ridge(w, h * (0.55 + l * 0.1), h * (0.45 - l * 0.1), rnd, 6);
    const g = ctx.createLinearGradient(0, h * 0.25, 0, h);
    const a = (0.18 + l * 0.18) * lt;
    g.addColorStop(0, `rgba(20,18,16,${a})`);
    g.addColorStop(0.6, `rgba(20,18,16,${a * 0.35})`);
    g.addColorStop(1, "rgba(20,18,16,0)");
    ctx.fillStyle = g;
    ridgePath(ctx, pts, h);
    ctx.fill();
  }

  // ensō: one brush stroke, heavy at the start, dry at the end
  const cx = w * (0.35 + rnd() * 0.3);
  const cy = h * 0.36;
  const R = Math.min(w, h) * 0.2;
  const start = rnd() * Math.PI * 2;
  const sweep = Math.PI * 2 * 0.9 * ease(t * 1.2);
  const steps = 160;
  ctx.fillStyle = "#16130f";
  for (let i = 0; i < steps * (sweep / (Math.PI * 2 * 0.9) || 0); i++) {
    const f = i / steps;
    const ang = start + f * Math.PI * 2 * 0.9;
    const pressure = Math.sin(Math.PI * Math.min(1, f * 1.3)) * (1 - f * 0.5);
    const r = 2 + pressure * 7;
    const jitter = Math.sin(i * 1.7 + seed) * 0.8;
    ctx.globalAlpha = f > 0.8 ? 0.5 + rnd() * 0.3 : 0.85;
    ctx.beginPath();
    ctx.ellipse(cx + Math.cos(ang) * (R + jitter), cy + Math.sin(ang) * (R + jitter), r, r * 0.7, ang, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  // a bird or two drifting
  ctx.strokeStyle = "#16130f";
  ctx.lineWidth = 1.2;
  for (let b = 0; b < 2; b++) {
    const bx = ((w * (0.6 + b * 0.12) + time * 6 * (b + 1)) % (w + 40)) - 20;
    const by = h * (0.18 + b * 0.06) + Math.sin(time * 2 + b) * 2;
    ctx.beginPath();
    ctx.moveTo(bx - 6, by - 2);
    ctx.quadraticCurveTo(bx - 3, by - 4, bx, by);
    ctx.quadraticCurveTo(bx + 3, by - 4, bx + 6, by - 2);
    ctx.stroke();
  }
  if (t > 0.6) seal(ctx, w - 34, h - 34, 22, initial, "#b3261e", paperC);
}

function riso(ctx: Ctx, w: number, h: number, { seed, initial, t, time }: PortraitInput) {
  const rnd = rng(seed);
  const pink = "#ff48b0";
  const blue = "#0078bf";
  const paperC = "#f7f1e6";
  ctx.fillStyle = paperC;
  ctx.fillRect(0, 0, w, h);
  const mis = 2.5 + Math.sin(time * 0.6) * 0.8; // misregistration
  ctx.save();
  ctx.globalCompositeOperation = "multiply";

  // pink sun, halftone
  const sx = w * (0.3 + rnd() * 0.4);
  const sy = h * 0.38;
  const sr = Math.min(w, h) * 0.24;
  ctx.fillStyle = pink;
  const dots = ease(t * 1.4);
  for (let y = sy - sr; y < sy + sr; y += 6) {
    for (let x = sx - sr; x < sx + sr; x += 6) {
      const d = Math.hypot(x - sx, y - sy) / sr;
      if (d > 1) continue;
      const r = 2.9 * (1 - d * 0.55) * dots;
      ctx.beginPath();
      ctx.arc(x + mis, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // blue hills, solid, offset
  for (let l = 0; l < 2; l++) {
    const lt = ease(t * 1.5 - 0.2 - l * 0.2);
    const pts = ridge(w, h * (0.6 + l * 0.14), h * 0.3, rnd, 5);
    ctx.globalAlpha = (0.55 + l * 0.3) * lt;
    ctx.fillStyle = blue;
    ridgePath(ctx, pts, h);
    ctx.fill();
  }
  // pink overprint stripe on the nearest hill
  ctx.globalAlpha = 0.6 * ease(t * 1.4 - 0.5);
  ctx.fillStyle = pink;
  const near = ridge(w, h * 0.86, h * 0.12, rnd, 4);
  ctx.save();
  ctx.translate(-mis, 0);
  ridgePath(ctx, near, h);
  ctx.fill();
  ctx.restore();
  ctx.restore();
  grain(ctx, w, h, rnd, "#3a2f2a", 1600, 0.1);
  if (t > 0.6) seal(ctx, w - 34, h - 34, 22, initial, blue, paperC);
}

// ---------------------------------------------------------------------------
// Scenes for empty states and the sorting show (light ink on the dark app background)
// ---------------------------------------------------------------------------

export type SceneKind = "mountains" | "sea" | "rings";

export function drawScene(ctx: Ctx, w: number, h: number, kind: SceneKind, t: number, time: number) {
  ctx.clearRect(0, 0, w, h);
  const ink = "rgba(231,229,228,0.7)";
  const ember = "#d0653f";
  const rnd = rng(kind === "sea" ? 7 : kind === "rings" ? 11 : 3);

  if (kind === "rings") {
    const cx = w / 2;
    const cy = h / 2;
    const R = Math.min(w, h) * 0.18;
    ctx.strokeStyle = ink;
    for (let i = 0; i < 18; i++) {
      const rr = R + i * 9 + Math.sin(time * 0.9 + i * 0.5) * 2;
      ctx.globalAlpha = Math.max(0, 0.5 - i * 0.025) * ease(t * 2 - i * 0.04);
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.arc(cx, cy, rr, time * 0.05 * (i % 2 ? 1 : -1), Math.PI * 2 * 0.97 + time * 0.05 * (i % 2 ? 1 : -1));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    return;
  }

  const horizon = h * (kind === "sea" ? 0.55 : 0.68);
  const sx = w * 0.62;
  const sy = h * 0.34 + Math.sin(time * 0.35) * 2;
  const sr = Math.min(w, h) * 0.12;
  ctx.fillStyle = ember;
  ctx.globalAlpha = 0.85 * ease(t * 2);
  ctx.beginPath();
  ctx.arc(sx, sy, sr, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 0.7;
  for (let i = 0; i < Math.floor(8 * ease(t * 1.6)); i++) {
    ctx.globalAlpha = 0.45 - i * 0.05;
    ctx.beginPath();
    ctx.arc(sx, sy, sr + 6 + i * 6, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  if (kind === "mountains") {
    for (let l = 0; l < 3; l++) {
      const lt = ease(t * 1.5 - l * 0.2);
      const pts = ridge(w, horizon - (3 - l) * h * 0.06, h * (0.4 - l * 0.08), rnd);
      ctx.save();
      ridgePath(ctx, pts, horizon);
      ctx.fillStyle = "#0c0a09";
      ctx.fill();
      ctx.clip();
      ctx.strokeStyle = ink;
      ctx.lineWidth = 0.6;
      ctx.globalAlpha = 0.5;
      hatch(ctx, w, h, 7 - l * 1.5, Math.PI * 0.32, lt);
      ctx.restore();
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1.1;
      strokeRidge(ctx, pts, lt);
    }
  }

  // water / ground lines
  ctx.strokeStyle = ink;
  ctx.lineWidth = 0.7;
  let y = horizon + 2;
  let gap = 3;
  const wt = ease(t * 1.4 - 0.3);
  while (y < h) {
    let x = rnd() * 30;
    while (x < w) {
      const len = 14 + rnd() * 60;
      const wob = Math.sin(time * 0.7 + y * 0.25 + x * 0.015) * 1;
      if (x < w * wt) {
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        ctx.moveTo(x, y + wob);
        ctx.lineTo(Math.min(w, x + len), y + wob);
        ctx.stroke();
      }
      x += len + 6 + rnd() * 16;
    }
    y += gap;
    gap *= 1.18;
  }
  ctx.globalAlpha = 1;

  if (kind === "sea") {
    // a small paper boat riding the swell
    const bx = w * 0.3 + Math.sin(time * 0.3) * 10;
    const by = horizon + 10 + Math.sin(time * 1.2) * 1.5;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(bx - 18, by);
    ctx.lineTo(bx + 18, by);
    ctx.lineTo(bx + 12, by + 7);
    ctx.lineTo(bx - 12, by + 7);
    ctx.closePath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx, by - 22);
    ctx.lineTo(bx + 12, by - 4);
    ctx.stroke();
  }

  // birds
  ctx.strokeStyle = ink;
  ctx.lineWidth = 1.1;
  for (let b = 0; b < 3; b++) {
    const bx = ((w * (0.15 + b * 0.1) + time * (8 + b * 3)) % (w + 40)) - 20;
    const by = h * (0.2 + b * 0.05) + Math.sin(time * 2.2 + b * 2) * 2;
    const flap = Math.sin(time * 6 + b) * 2;
    ctx.beginPath();
    ctx.moveTo(bx - 7, by - 2 - flap);
    ctx.quadraticCurveTo(bx - 3, by - 4, bx, by);
    ctx.quadraticCurveTo(bx + 3, by - 4, bx + 7, by - 2 - flap);
    ctx.stroke();
  }
}
