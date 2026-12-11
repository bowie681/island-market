import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const [address, directory] = process.argv.slice(2);
if (!address || !directory) throw Error("Use HTTPS_ORIGIN FROZEN_RELEASE_DIRECTORY");
const origin = new URL(address);
assert.equal(origin.protocol, "https:");
const manifest = JSON.parse(await readFile(resolve(directory, "manifest.json"), "utf8"));
const assets = Object.entries(manifest).filter(([name]) => name.startsWith("dist/"));
let next = 0;
let size = 0;
await Promise.all(Array.from({ length: 5 }, async () => {
  while (next < assets.length) {
    const [name, hash] = assets[next++];
    const route = name === "dist/index.html" ? "/" : name.slice(4);
    const response = await fetch(new URL(route, origin));
    assert.equal(response.status, 200, route);
    const data = Buffer.from(await response.arrayBuffer());
    assert.equal(createHash("sha256").update(data).digest("hex"), hash, route);
    size += data.length;
  }
}));
console.log(JSON.stringify({ origin: origin.origin, sha256VerifiedFiles: assets.length, decodedBytes: size }));
