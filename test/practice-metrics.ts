import { readFile, writeFile } from "node:fs/promises";
import type { Page, TestInfo } from "@playwright/test";

type Sample = { frames: number; p95Ms: number; over50Ms: number; inputToFrameMs?: number };
type Probe = { samples: number[]; input: number | null; frame: number; latency?: number };
declare global { interface Window { practiceProbe?: Probe } }

export async function startSample(page: Page, feedbackSelector?: string) {
  await page.evaluate(selector => {
    const probe: Probe = { samples: [], input: null, frame: 0 };
    window.practiceProbe = probe;
    if (selector) document.addEventListener("pointerdown", event => { probe.input = event.timeStamp; },
      { once: true, capture: true });
    let previous: number | undefined;
    const tick = (stamp: number) => {
      if (previous !== undefined) probe.samples.push(stamp - previous);
      previous = stamp;
      if (selector && probe.input !== null && probe.latency === undefined && document.querySelector(selector)) {
        probe.latency = Math.max(0, performance.now() - probe.input);
      }
      probe.frame = requestAnimationFrame(tick);
    };
    probe.frame = requestAnimationFrame(tick);
  }, feedbackSelector);
}

export function endSample(page: Page): Promise<Sample> {
  return page.evaluate(() => {
    const probe = window.practiceProbe!;
    cancelAnimationFrame(probe.frame);
    delete window.practiceProbe;
    const sorted = probe.samples.sort((a, b) => a - b);
    if (!sorted.length) throw Error("No foreground frames sampled");
    return { frames: sorted.length, p95Ms: +sorted[Math.ceil(sorted.length * .95) - 1].toFixed(1),
      over50Ms: sorted.filter(ms => ms > 50).length, inputToFrameMs: probe.latency };
  });
}

export async function saveSamples(info: TestInfo, page: Page, samples: Record<string, Sample>) {
  const viewport = page.viewportSize();
  const profile = await page.evaluate(() => ({ userAgent: navigator.userAgent,
    dpr: window.devicePixelRatio, reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches }));
  const report = { viewport, ...profile, samples };
  const path = info.outputPath("practice-performance.json");
  await writeFile(path, JSON.stringify(report, null, 2) + "\n");
  await info.attach("practice-performance", { contentType: "application/json", path });
  const baselineFile = process.env.ISLAND_PERF_BASELINE;
  if (!baselineFile) return;
  const baseline: typeof report = JSON.parse(await readFile(baselineFile, "utf8"));
  if (JSON.stringify(baseline.viewport) !== JSON.stringify(viewport) || baseline.dpr !== profile.dpr ||
      baseline.userAgent !== profile.userAgent || baseline.reducedMotion !== profile.reducedMotion)
    throw Error("Use a performance baseline captured with this browser and viewport");
  for (const [name, current] of Object.entries(samples)) {
    const previous = baseline.samples[name];
    if (!previous) throw Error("Missing baseline for " + name);
    for (const metric of ["p95Ms", "inputToFrameMs"] as const) {
      const value = current[metric], reference = previous[metric];
      if (reference !== undefined && (value === undefined || value > reference + Math.max(8.4, reference * .25))) {
        throw Error(name + " " + metric + " regressed from " + reference + " to " + value);
      }
    }
  }
}
