import { useEffect, useRef, useState } from "react";
import { Music2, VolumeOff } from "lucide-react";

const preference = "island.music.enabled";
const soundtrack = "/assets/island/audio/web/tidal-harbor.m4a";

export function BackgroundMusic() {
  const player = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const audio = player.current;
    if (!audio) return;
    audio.volume = .3;
    try {
      if (localStorage.getItem(preference) === "1") void audio.play().catch(() => {});
    } catch { /* The control still works when storage is unavailable. */ }
  }, []);

  async function toggle() {
    const audio = player.current;
    if (!audio) return;
    const enable = audio.paused;
    try {
      if (enable) {
        setUnavailable(false);
        await audio.play();
      } else {
        audio.pause();
      }
    } catch (error) {
      // A second tap can pause the track before play() settles.
      if (error instanceof DOMException && error.name === "AbortError") return;
      setUnavailable(true);
      return;
    }
    try { localStorage.setItem(preference, audio.paused ? "0" : "1"); } catch { /* Optional preference. */ }
  }

  return <div className="music-control">
    <audio ref={player} src={soundtrack} preload="none" loop
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
    <button type="button" className="music-toggle" aria-label="背景音乐" title={playing ? "关闭背景音乐" : "播放背景音乐"} aria-pressed={playing} onClick={() => void toggle()}>
      {playing ? <Music2 size={17} /> : <VolumeOff size={17} />}<span>音乐{playing ? "开" : "关"}</span>
    </button>
    {unavailable && <span role="status" className="music-status">音乐暂不可播放</span>}
  </div>;
}
