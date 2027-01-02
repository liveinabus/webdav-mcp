import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/hosting/validation-worker.ts";
const url="https://owner-private.example.invalid/";
test("setup page requires a verified identity and never reads credentials", async()=>{
 const env={WEBDAV_ALLOWED_USER_ID:"synthetic-owner",get WEBDAV_PASSWORD(): never {throw Error("must not access")}};
 assert.equal((await worker.fetch(new Request(url),env)).status,401);
 const response=await worker.fetch(new Request(url,{headers:{"oai-authenticated-user-id":"synthetic-owner"}}),env);
 assert.equal(response.status,200);
 assert.equal(response.headers.get("cache-control"),"no-store");
 assert.match(await response.text(),/configured and matched/);
 const other=await worker.fetch(new Request(url,{headers:{"oai-authenticated-user-id":"different"}}),env);
 assert.match(await other.text(),/not configured or not matched/);
});
test("setup page cannot mutate files or bypass MCP",async()=>{
 assert.equal((await worker.fetch(new Request(url,{method:"POST"}),{})).status,405);
 const res=await worker.fetch(new Request(url+"mcp",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"list_files"}})}),{});
 assert.equal((await res.json()).result.structuredContent.error.code,"ACCESS_DENIED");
});
