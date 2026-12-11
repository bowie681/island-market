const clips = ["dice_ceramic_a", "dice_ceramic_b", "dice_felt"] as const;

export function createDiceSound() {
  let context: AudioContext | undefined;
  let loading = false;
  let buffers: (AudioBuffer | undefined)[] = [];
  let disposed = false;
  const controller = new AbortController();
  async function load(ctx: AudioContext, name: string) {
    for (const [directory, extension] of [["web", "ogg"], ["wav", "wav"]]) {
      if (controller.signal.aborted) return;
      try {
        const res = await fetch("/assets/island/audio/" + directory + "/" + name + "." + extension,
          { signal: controller.signal });
        if (res.ok) return await ctx.decodeAudioData(await res.arrayBuffer());
      } catch { /* Safari versions differ in their Ogg decoders. */ }
    }
  }
  function unlock() {
    if (disposed || typeof AudioContext === "undefined") return;
    try {
      context ??= new AudioContext();
      const ctx = context;
      if (ctx.state !== "running") void ctx.resume().catch(() => {});
      if (loading) return;
      loading = true;
      void Promise.all(clips.map(async (name, index) => {
        const buffer = await load(ctx, name);
        if (!disposed) buffers[index] = buffer;
      }));
    } catch { /* Audio can be disabled at the browser level. */ }
  }
  function hit(index: number, volume = 1) {
    const buffer = buffers[index] ?? buffers.find(Boolean);
    if (!context || context.state !== "running" || !buffer || disposed) return;
    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = buffer;
    gain.gain.value = volume * (index === 2 ? .57 : .68);
    source.playbackRate.value = index === 1 ? .94 : index === 0 ? 1.08 : 1;
    source.connect(gain).connect(context.destination);
    source.onended = () => { source.disconnect(); gain.disconnect(); };
    source.start();
  }
  function dispose() {
    disposed = true;
    controller.abort();
    if (context && context.state !== "closed") void context.close().catch(() => {});
    buffers = [];
  }
  return { unlock, hit, dispose };
}
