import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, copyFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const archive = join(root, ".island-releases");
const [action = "freeze", name, sourceRelease] = process.argv.slice(2);
const inputs = ["dist", "src", "package.json", "package-lock.json", "wrangler.jsonc", "tsconfig.json", "tsconfig.worker.json", "index.html"];
const mapsFile = "island-maps.json";
const legacyMapsFile = "海岛地图模板.json";
const sha = data => createHash("sha256").update(data).digest("hex");
for (const label of [name, sourceRelease]) if (label && !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(label)) throw Error("Use a release name inside .island-releases");
async function verify(directory) {
  const files = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8"));
  for (const [path, expected] of Object.entries(files)) assert.equal(sha(await readFile(join(directory, path))), expected, path);
  return files;
}
if (action === "verify" && name) {
  console.log("Verified", Object.keys(await verify(join(archive, name))).length, "files in", name);
} else if (action === "freeze") {
  await mkdir(archive, { recursive: true });
  const stage = await mkdtemp(join(archive, ".staging-"));
  try {
    const sourceDirectory = sourceRelease ? join(archive, sourceRelease) : root;
    const sourceManifest = sourceRelease ? await verify(sourceDirectory) : null;
    // Old source bundles still import the original filename.
    const sourceMaps = sourceManifest && !Object.hasOwn(sourceManifest, mapsFile) ? legacyMapsFile : mapsFile;
    for (const file of [...inputs, sourceMaps]) await cp(join(sourceDirectory, file), join(stage, file), { recursive: true });
    if (name) {
      const previous = join(archive, name);
      await verify(previous);
      for (const entry of await readdir(join(previous, "dist/assets"), { withFileTypes: true })) {
        if (!entry.isFile() || !/[-.][\w-]{8}\.(js|css)$/.test(entry.name)) continue;
        const target = join(stage, "dist/assets", entry.name);
        const source = join(previous, "dist/assets", entry.name);
        if (await access(target).then(() => true, () => false)) assert.equal(sha(await readFile(target)), sha(await readFile(source)), entry.name);
        else await copyFile(source, target);
      }
    }
    const manifest = {};
    for (const file of (await readdir(stage, { recursive: true, withFileTypes: true })).filter(file => file.isFile())
      .map(file => join(file.parentPath, file.name).slice(stage.length + 1)).sort()) {
      manifest[file] = sha(await readFile(join(stage, file)));
    }
    const contents = JSON.stringify(manifest, null, 2) + "\n";
    const label = "island-" + sha(contents).slice(0, 16);
    await writeFile(join(stage, "manifest.json"), contents);
    await symlink(join(root, "node_modules"), join(stage, "node_modules"), "dir");
    try { await rename(stage, join(archive, label)); }
    catch (error) {
      if (!["ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
      assert.deepEqual(await verify(join(archive, label)), manifest);
    }
    console.log(label);
  } finally { await rm(stage, { recursive: true, force: true }); }
} else throw Error("Use freeze [asset-release] [source-release] or verify RELEASE");
