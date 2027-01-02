import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
const dir = await mkdtemp(join(process.cwd(), ".ci-build-"));
try {
  await cp("src", join(dir,"src"), {recursive:true});
  await cp("licenses", join(dir,"licenses"), {recursive:true});
  await cp("package-lock.json", join(dir,"package-lock.json"));
  await mkdir(join(dir,".openai"));
  const manifest = {project_id:"appgprj_synthetic_fixture",capabilities:["mcp"]};
  await writeFile(join(dir,".openai/hosting.json"),JSON.stringify(manifest));
  execFileSync(process.execPath,[resolve("scripts/build-sites.mjs")],{cwd:dir,stdio:"inherit"});
  assert.deepEqual(JSON.parse(await readFile(join(dir,"dist/.openai/hosting.json"),"utf8")),manifest);
  const bundled=join(dir,"dist/server/index.js");
  const source=await readFile(bundled,"utf8");
  assert.ok(source.includes("Copyright (c) Contributors") && source.includes("Copyright Louis-Dominique Dubeau and contributors to xmlchars"));
  const {default:worker}=await import(pathToFileURL(bundled).href);
  const req=(method,params={})=>new Request("https://synthetic.invalid/mcp",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})});
  const list=await (await worker.fetch(req("tools/list"),{})).json();
  assert.equal(list.result.tools.length,8);
  const denied=await (await worker.fetch(req("tools/call",{name:"list_files"}),{})).json();
  assert.equal(denied.result.structuredContent.error.code,"ACCESS_DENIED");
  assert.equal((await worker.fetch(new Request("https://synthetic.invalid/"),{})).status,401);
  console.log("Synthetic Worker build, notices, discovery and denial passed.");
} finally { await rm(dir,{recursive:true,force:true}); }
