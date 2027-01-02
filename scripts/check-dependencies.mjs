import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const root = JSON.parse(await readFile("package.json", "utf8"));
const lock = JSON.parse(await readFile("package-lock.json", "utf8"));
assert.equal(lock.lockfileVersion, 3);
const permitted = new Set(["MIT", "ISC", "Apache-2.0"]);
for (const dependencies of [root.dependencies, root.devDependencies]) {
  for (const [name, version] of Object.entries(dependencies ?? {})) {
    assert.match(version, /^\d+\.\d+\.\d+$/, `Pin ${name} to an exact release`);
    assert.equal(lock.packages[`node_modules/${name}`]?.version, version);
  }
}
for (const [name, item] of Object.entries(lock.packages)) {
  if (!name) continue;
  assert.ok(permitted.has(item.license), `Review license for ${name}`);
  const url = new URL(item.resolved);
  assert.equal(url.origin, "https://registry.npmjs.org", `Review source for ${name}`);
  assert.ok(!url.username && !url.password && !url.search && !url.hash);
  assert.match(item.integrity, /^sha512-[A-Za-z0-9+/]+={0,2}$/, `Missing integrity for ${name}`);
}
console.log("Locked dependency sources, integrity and declared licenses passed.");
