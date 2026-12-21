#!/usr/bin/env node
/**
 * Prints `tag=vX.Y.Z` for the next release: `X.Y` from package.json, `Z` one above the highest patch already tagged
 * `vX.Y.*` in this repository, or package.json's own patch when that line has no tag yet.
 *
 *   node scripts/next-version.mjs            (needs the tags: a full clone or `git fetch --tags`)
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** The next tag for `version` (package.json's) given every tag in the repository. */
export function nextTag(version, tags) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (m === null)
    throw new Error(`package.json version "${version}" is not X.Y.Z`);
  const line = new RegExp(`^v${m[1]}\\.${m[2]}\\.(\\d+)$`);
  let patch = Number(m[3]) - 1;
  for (const tag of tags) {
    const t = line.exec(tag);
    if (t !== null) patch = Math.max(patch, Number(t[1]));
  }
  return `v${m[1]}.${m[2]}.${patch + 1}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { version } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  const tags = execFileSync("git", ["tag", "--list", "v*"], {
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
  console.log(`tag=${nextTag(version, tags)}`);
}
