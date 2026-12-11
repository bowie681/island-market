import { useEffect, useState } from "react";

// Both cameras express displacement from the island centre in CSS pixels.
interface PanSurface {
  x: number; y: number;
  limitX: number; limitY: number;
  draw: (x: number, y: number) => void;
}

const clamp = (n: number, limit: number) => Math.max(-limit, Math.min(limit, n));
function dragPosition(value: number, limit: number, reduced: boolean) {
  const edge = clamp(value, limit);
  // A tight elastic edge also gives feedback when the whole island already fits.
  return reduced ? edge : edge + 18 * Math.tanh((value - edge) / 64);
}

export class BoardPan {
  private surface?: PanSurface;
  private frame = 0;
  private last = 0;
  private vx = 0;
  private vy = 0;
  private reduced = false;
  private x = 0;
  private y = 0;

  // A tap that arrests a moving board must never place a piece.
  stop() {
    const moving = Boolean(this.frame);
    if (moving) cancelAnimationFrame(this.frame);
    this.frame = 0;
    const s = this.surface;
    if (s && (Math.abs(this.x) > s.limitX || Math.abs(this.y) > s.limitY)) {
      s.draw(clamp(this.x, s.limitX), clamp(this.y, s.limitY));
    }
    this.surface = undefined;
    return moving;
  }

  move(dx: number, dy: number, event: { pointerType: string; timeStamp: number }, start: () => PanSurface) {
    const touch = event.pointerType === "touch";
    let gain = touch ? .84 : .94;
    if (!this.surface) {
      this.surface = start();
      this.reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      this.last = event.timeStamp;
      this.vx = this.vy = 0;
      // Ease past the tap threshold without jumping the entire dead zone.
      gain *= Math.max(0, 1 - 3 / Math.max(1, Math.hypot(dx, dy)));
    }
    const s = this.surface;
    const dt = event.timeStamp - this.last;
    this.last = event.timeStamp;
    if (touch && dt > 0) {
      const weight = 1 - Math.exp(-dt / 32);
      this.vx += (dx * gain / dt - this.vx) * weight;
      this.vy += (dy * gain / dt - this.vy) * weight;
    }
    // Cap stored overshoot too, so reversing a long drag responds promptly.
    s.x = clamp(s.x + dx * gain, s.limitX + 92);
    s.y = clamp(s.y + dy * gain, s.limitY + 92);
    this.x = dragPosition(s.x, s.limitX, this.reduced);
    this.y = dragPosition(s.y, s.limitY, this.reduced);
    s.draw(this.x, this.y);
  }

  release(time: number) {
    const s = this.surface;
    if (!s || this.reduced) return this.stop();
    // Kill stale momentum when the finger pauses. Limit even a fast flick to
    // a short glide so the next intersection stays within reach.
    const speed = Math.hypot(this.vx, this.vy);
    const freshness = Math.max(0, 1 - (time - this.last) / 80);
    const distance = Math.min(42, Math.max(0, speed * freshness - .18) * 47);
    const scale = distance / (speed || 1);
    const { x, y } = this;
    const endX = clamp(Math.abs(x) > s.limitX ? x : x + this.vx * scale, s.limitX);
    const endY = clamp(Math.abs(y) > s.limitY ? y : y + this.vy * scale, s.limitY);
    const travel = Math.hypot(endX - x, endY - y);
    if (travel < .5) return this.stop();
    const duration = Math.min(230, 125 + travel * 3);
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / duration));
      const remaining = (1 - t) ** 3;
      this.x = endX + (x - endX) * remaining;
      this.y = endY + (y - endY) * remaining;
      s.draw(this.x, this.y);
      if (t < 1) this.frame = requestAnimationFrame(tick);
      else this.stop();
    };
    this.frame = requestAnimationFrame(tick);
  }
}

export function useBoardPan() {
  const [pan] = useState(() => new BoardPan());
  useEffect(() => {
    const stop = () => pan.stop();
    window.addEventListener("resize", stop);
    document.addEventListener("visibilitychange", stop);
    return () => {
      window.removeEventListener("resize", stop);
      document.removeEventListener("visibilitychange", stop);
      stop();
    };
  }, [pan]);
  return pan;
}
