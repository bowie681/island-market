import { useEffect, useEffectEvent, useState } from "react";

type MotionAPI = typeof DeviceMotionEvent & {
  requestPermission?: () => Promise<string>;
};
type Vector = { x: number; y: number; z: number };

function vector(value: DeviceMotionEventAcceleration | null): Vector | undefined {
  if (value?.x == null || value.y == null || value.z == null) return;
  return { x: value.x, y: value.y, z: value.z };
}

export function usePhoneShake(
  active: boolean, syncKey: string | number, swing: (x: number, y: number) => void,
  reset: () => void, roll: () => void,
) {
  const [enabled, setEnabled] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [shaking, setShaking] = useState(false);
  const [notice, setNotice] = useState("");
  const onSwing = useEffectEvent(swing);
  const onReset = useEffectEvent(reset);
  const onRoll = useEffectEvent(roll);

  async function toggle() {
    setNotice("");
    if (enabled) { setEnabled(false); return; }
    const api: MotionAPI | undefined = window.DeviceMotionEvent;
    if (!window.isSecureContext || !api) {
      setNotice("摇手机需要 HTTPS 和运动传感器。你也可以按住骰子滑动。");
      return;
    }
    setRequesting(true);
    try {
      if (api.requestPermission && await api.requestPermission() !== "granted") {
        setNotice("运动权限未开启，仍可用手指甩骰。");
        return;
      }
      setEnabled(true);
    } catch {
      setNotice("无法读取运动传感器，仍可用手指甩骰。");
    } finally {
      setRequesting(false);
    }
  }

  useEffect(() => {
    if (!enabled || !active) return;
    let gravity: Vector | undefined;
    let lastImpulse: Vector | undefined;
    let impulses = 0;
    let inMotion = false;
    let settleTimer = 0;
    let sensorTimer = 0;
    let waitingForData = true;
    function clear() {
      window.clearTimeout(settleTimer);
      gravity = undefined;
      lastImpulse = undefined;
      impulses = 0;
      if (inMotion) {
        inMotion = false;
        setShaking(false);
        onReset();
      }
    }
    function listen(event: DeviceMotionEvent) {
      if (document.hidden) return;
      let a = vector(event.acceleration);
      if (!a) {
        const raw = vector(event.accelerationIncludingGravity);
        if (!raw) return;
        gravity ??= { ...raw };
        a = { x: raw.x - gravity.x, y: raw.y - gravity.y, z: raw.z - gravity.z };
        gravity = { x: gravity.x + a.x * .18, y: gravity.y + a.y * .18, z: gravity.z + a.z * .18 };
      }
      if (waitingForData) {
        waitingForData = false;
        window.clearTimeout(sensorTimer);
        setNotice("");
      }
      const strength = Math.hypot(a.x, a.y, a.z);
      // Count distinct impulses, so repeated readings from a tilted phone cannot arm a throw.
      if (strength < 2.5) { lastImpulse = undefined; return; }
      if (strength >= 7 && (!lastImpulse || a.x * lastImpulse.x + a.y * lastImpulse.y + a.z * lastImpulse.z < 0)) {
        impulses++;
        lastImpulse = a;
      }
      if (!impulses) return;
      if (impulses >= 3) {
        if (!inMotion) { inMotion = true; setShaking(true); }
        onSwing(a.x, a.y || a.z);
      }
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        const shouldRoll = inMotion && !document.hidden;
        clear();
        if (shouldRoll) onRoll();
      }, 450);
    }
    function visibility() {
      clear();
      window.clearTimeout(sensorTimer);
      if (!document.hidden) {
        waitingForData = true;
        sensorTimer = window.setTimeout(() => {
          setNotice("尚未收到运动数据，仍可用手指甩骰。");
        }, 3500);
      }
    }
    visibility();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("devicemotion", listen);
    return () => {
      clear();
      window.clearTimeout(sensorTimer);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("devicemotion", listen);
    };
  }, [active, enabled, syncKey]);
  return { enabled, requesting, shaking, notice, toggle };
}
