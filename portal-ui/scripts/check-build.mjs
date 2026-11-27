// U13: `node scripts/check-build.mjs <dist>`. Exits 1 listing each failure.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkBuild } from "./check-build-rules.mjs";

const dist = process.argv[2] ?? "dist";
const files = {};
try {
  files["index.html"] = readFileSync(join(dist, "index.html"), "utf8");
} catch {
  // reported as missing by checkBuild
}
let assets = [];
try {
  assets = readdirSync(join(dist, "assets"));
} catch {
  // no assets directory: only index.html is checked
}
for (const name of assets) {
  files[`assets/${name}`] = readFileSync(join(dist, "assets", name), "utf8");
}

const failures = checkBuild(files);
if (failures.length > 0) {
  console.error(`check:build failed (${dist}):\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log(`check:build ok: ${Object.keys(files).length} files in ${dist}`);
