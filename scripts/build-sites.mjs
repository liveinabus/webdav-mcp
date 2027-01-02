import { build } from "esbuild";
import { mkdir, copyFile, readFile } from "node:fs/promises";
const manifest=JSON.parse(await readFile(".openai/hosting.json","utf8"));
if (typeof manifest.project_id !== "string" || !manifest.project_id.startsWith("appgprj_") || !Array.isArray(manifest.capabilities) || !manifest.capabilities.includes("mcp") || manifest.static) throw Error("Private Sites MCP manifest required");
await mkdir("dist/server",{recursive:true});
await mkdir("dist/.openai",{recursive:true});
// Bundle upstream notices alongside the runtime parser code. A runtime
// dependency version change requires a reviewed matching notice.
const lock=JSON.parse(await readFile("package-lock.json","utf8"));
const notices=await Promise.all(["saxes","xmlchars"].map(async name=>{
  const version=lock.packages["node_modules/"+name]?.version;
  if (!/^\d+\.\d+\.\d+$/.test(version??"")) throw Error("Review runtime dependency version");
  return readFile("licenses/"+name+"-"+version+".txt","utf8");
}));
const banner={js:"/*! Third-party runtime notices\n"+notices.join("\n\n").replaceAll("*/","* /")+"\n*/"};
await build({banner,entryPoints:["src/hosting/validation-worker.ts"],bundle:true,format:"esm",platform:"browser",target:"es2022",outfile:"dist/server/index.js"});
await copyFile(".openai/hosting.json","dist/.openai/hosting.json");
