import { build } from "esbuild";
import { mkdir, copyFile, readFile } from "node:fs/promises";
const manifest=JSON.parse(await readFile(".openai/hosting.json","utf8"));
if (typeof manifest.project_id !== "string" || !manifest.project_id.startsWith("appgprj_") || !Array.isArray(manifest.capabilities) || !manifest.capabilities.includes("mcp") || manifest.static) throw Error("Private Sites MCP manifest required");
await mkdir("dist/server",{recursive:true});
await mkdir("dist/.openai",{recursive:true});
await build({entryPoints:["src/hosting/validation-worker.ts"],bundle:true,format:"esm",platform:"browser",target:"es2022",outfile:"dist/server/index.js"});
await copyFile(".openai/hosting.json","dist/.openai/hosting.json");
