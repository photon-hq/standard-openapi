import { execFileSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Buildspace's package-stage workflow runs this to pack the production candidate
// at $RELEASE_VERSION. Every subpath's ESM and CJS entry is loaded from the
// archive as packed, resolving dependencies from this checkout's node_modules.
const stable = /^\d+\.\d+\.\d+$/u;
const destination = process.env.PACK_DESTINATION;
if (!destination) {
  throw new Error("PACK_DESTINATION is required");
}
const releaseVersion = process.env.RELEASE_VERSION;
if (!releaseVersion || !stable.test(releaseVersion)) {
  throw new Error("RELEASE_VERSION must be a stable X.Y.Z version");
}
const original = await readFile("package.json", "utf8");
const manifest = JSON.parse(original);
const version = `${releaseVersion}${process.env.RELEASE_SUFFIX ?? ""}`;
execFileSync("pnpm", ["build"], { stdio: "inherit" });
try {
  await writeFile(
    "package.json",
    `${JSON.stringify({ ...manifest, version }, null, 2)}\n`,
  );
  execFileSync("pnpm", ["pack", "--pack-destination", destination], {
    stdio: "inherit",
  });
} finally {
  await writeFile("package.json", original);
}

const archive = join(
  destination,
  `${manifest.name.slice(1).replace("/", "-")}-${version}.tgz`,
);
await mkdir("node_modules/.cache", { recursive: true });
const unpacked = await mkdtemp(resolve("node_modules/.cache/pack-release-"));
try {
  execFileSync("tar", ["-xzf", archive, "-C", unpacked]);
  const root = join(unpacked, "package");
  const { exports } = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  );
  const require = createRequire(join(root, "package.json"));
  await Promise.all(
    Object.entries(exports).map(async ([subpath, entry]) => {
      await access(join(root, entry.import.types));
      await access(join(root, entry.require.types));
      const esm = await import(
        pathToFileURL(join(root, entry.import.default)).href
      );
      const cjs = require(join(root, entry.require.default));
      const names = Object.keys(esm).sort().join();
      if (!names || names !== Object.keys(cjs).sort().join()) {
        throw new Error(`${subpath}: the packed ESM and CJS exports differ`);
      }
    }),
  );
} finally {
  await rm(unpacked, { force: true, recursive: true });
}
