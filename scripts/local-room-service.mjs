import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

export async function withLocalRoomService(run, directory = process.env.ISLAND_TEST_RELEASE ?? root) {
  const reservation = net.createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  const store = await mkdtemp(join(tmpdir(), "island-rehearsal-"));
  const origin = "http://127.0.0.1:" + port;
  const service = spawn(process.execPath, [join(root, "node_modules/wrangler/bin/wrangler.js"),
    "dev", "--local", "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", "0", "--persist-to", store,
    "--no-live-reload", "--no-show-interactive-dev-session", "--log-level", "error",
  ], { cwd: directory, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
  let log = "";
  for (const stream of [service.stdout, service.stderr]) stream.on("data", data => { log = (log + data).slice(-4000); });
  try {
    const end = performance.now() + 25_000;
    while (performance.now() < end && service.exitCode === null) {
      const responding = await fetch(origin).then(response => response.ok, () => false);
      if (responding) return await run({ origin, store });
      await delay(100);
    }
    throw Error("Worker did not start: " + log);
  } finally {
    if (service.exitCode === null && service.signalCode === null) {
      const exit = once(service, "exit");
      process.kill(-service.pid, "SIGTERM");
      await exit;
    }
    await rm(store, { recursive: true, force: true });
  }
}
