"use client";

import { useEffect, useRef } from "react";
import { drawPortrait, drawScene, hashSeed, type ArtStyle, type SceneKind } from "./draw";

type Props =
  | { variant: "portrait"; style: ArtStyle; seedKey: string; initial: string; className?: string; label: string }
  | { variant: "scene"; scene: SceneKind; className?: string; label: string; loop?: boolean };

const DRAW_IN_SECONDS = 1.6;
const FPS = 30;

/**
 * A canvas that draws itself in, then (for scenes) keeps gently moving while visible.
 * Respects reduced motion: draws the finished frame once.
 */
export function InkArt(props: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const style = props.variant === "portrait" ? props.style : null;
  const seedKey = props.variant === "portrait" ? props.seedKey : null;
  const initial = props.variant === "portrait" ? props.initial : null;
  const scene = props.variant === "scene" ? props.scene : null;
  const loop = props.variant === "scene" ? (props.loop ?? true) : false;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const seed = seedKey ? hashSeed(seedKey) : 0;

    let w = 0;
    let h = 0;
    const paint = (t: number, time: number) => {
      if (!w || !h) return;
      ctx.save();
      if (style) drawPortrait(ctx, w, h, { style, seed, initial: initial ?? "", t, time });
      else if (scene) drawScene(ctx, w, h, scene, t, time);
      ctx.restore();
    };
    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = canvas.getBoundingClientRect();
      w = rect.width;
      h = rect.height;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    let raf = 0;
    let visible = true;
    let last = 0;
    const started = performance.now();
    const frame = (now: number) => {
      const elapsed = (now - started) / 1000;
      const t = Math.min(1, elapsed / DRAW_IN_SECONDS);
      if (now - last >= 1000 / FPS) {
        last = now;
        paint(t, elapsed);
      }
      // always finish drawing in; only the gentle loop pauses while off-screen
      if (t < 1 || (loop && visible)) raf = requestAnimationFrame(frame);
    };
    const start = () => {
      cancelAnimationFrame(raf);
      if (reduced) paint(1, 0);
      else raf = requestAnimationFrame(frame);
    };
    start();

    const ro = new ResizeObserver(() => {
      resize();
      if (reduced || !loop) paint(1, (performance.now() - started) / 1000);
    });
    ro.observe(canvas);
    const io = new IntersectionObserver(([entry]) => {
      const was = visible;
      visible = entry.isIntersecting;
      if (visible && !was && loop && !reduced) raf = requestAnimationFrame(frame);
    });
    io.observe(canvas);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
    };
  }, [style, seedKey, initial, scene, loop]);

  return props.label ? (
    <canvas ref={ref} role="img" aria-label={props.label} className={props.className} />
  ) : (
    <canvas ref={ref} aria-hidden className={props.className} />
  );
}
