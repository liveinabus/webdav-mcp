import { WebDavTransport, type FetchClient } from "../webdav/transport.ts";
import { WebDavReadService } from "../service/read-service.ts";
import { WebDavWriteService } from "../service/write-service.ts";
import { WebDavSearchService } from "../service/search-service.ts";
import { WebDavToolAdapter, type ToolServices } from "../mcp/tool-adapter.ts";
import { isRecord, listToolDefinitions } from "../mcp/tool-definitions.ts";

export interface SitesEnvironment {
  WEBDAV_BASE_URL?:string;
  WEBDAV_ROOT?:string;
  WEBDAV_USERNAME?:string;
  WEBDAV_PASSWORD?:string;
  WEBDAV_ALLOWED_USER_ID?:string;
}
export const MCP_VERSION="2026-07-28";
export const MAX_RPC_BODY_BYTES=8*1024*1024;
type RpcId=string|number|null;
const headers={"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};

function json(value:unknown,status=200):Response{
  return new Response(JSON.stringify(value),{status,headers});
}
function rpcError(id:RpcId,code:number,message:string,status=200):Response{
  return json({jsonrpc:"2.0",id,error:{code,message}},status);
}
function rpcResult(id:RpcId,result:unknown):Response{return json({jsonrpc:"2.0",id,result});}
function validId(id:unknown):id is RpcId{
  return id===null||(typeof id==="string"&&id.length<=256)||(typeof id==="number"&&Number.isSafeInteger(id));
}
class BodyLimitError extends Error{}

async function parseBody(request:Request):Promise<unknown>{
  const declared=request.headers.get("content-length");
  if(declared!==null&&(!/^\d+$/u.test(declared)||Number(declared)>MAX_RPC_BODY_BYTES))throw new BodyLimitError();
  if(!request.body)throw new SyntaxError();
  const reader=request.body.getReader();
  let buffer=new Uint8Array(8192),total=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      const next=total+value.byteLength;
      if(next>MAX_RPC_BODY_BYTES){void reader.cancel().catch(()=>{});throw new BodyLimitError();}
      if(next>buffer.length){
        const expanded=new Uint8Array(Math.min(MAX_RPC_BODY_BYTES,Math.max(next,buffer.length*2)));
        expanded.set(buffer.subarray(0,total));buffer=expanded;
      }
      buffer.set(value,total);total=next;
    }
  }finally{reader.releaseLock();}
  return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(buffer.subarray(0,total)));
}

function servicesFromEnv(env:SitesEnvironment,fetchClient?:FetchClient):ToolServices{
  const required=(value:unknown):string=>{if(typeof value!=="string"||!value)throw new Error("INVALID_CONFIG");return value;};
  const transport=new WebDavTransport({
    baseUrl:required(env.WEBDAV_BASE_URL),root:required(env.WEBDAV_ROOT),
    username:required(env.WEBDAV_USERNAME),password:required(env.WEBDAV_PASSWORD),
  },fetchClient);
  const read=new WebDavReadService(transport);
  return {read,write:new WebDavWriteService(transport),search:new WebDavSearchService(read)};
}

/**
 * Sites-specific ingress: only deploy behind the authenticated Sites gateway.
 * The gateway authenticates and injects oai-authenticated-user-id. A direct
 * public HTTP host MUST NOT trust this header without its own verified boundary.
 * No site identity, credentials or actual owner ID is compiled into this worker.
 */
export function createSitesMcpHandler(fetchClient?:FetchClient){
  return async function handle(request:Request,env:SitesEnvironment):Promise<Response>{
    if(new URL(request.url).pathname!=="/mcp")return json({error:"NOT_FOUND"},404);
    if(request.method!=="POST")return new Response(null,{status:405,headers:{Allow:"POST","Cache-Control":"no-store"}});
    if(!/^application\/json(?:\s*;.*)?$/i.test(request.headers.get("content-type")??"")){
      return rpcError(null,-32600,"Expected application/json",415);
    }
    let body:unknown;
    try{body=await parseBody(request);}
    catch(error){return error instanceof BodyLimitError?rpcError(null,-32600,"Request too large",413):rpcError(null,-32700,"Parse error",400);}
    if(!isRecord(body)||body.jsonrpc!=="2.0"||typeof body.method!=="string"||
      (Object.hasOwn(body,"id")&&!validId(body.id)))return rpcError(null,-32600,"Invalid Request",400);
    // No mutating notification can execute without a correlation ID.
    if(!Object.hasOwn(body,"id"))return new Response(null,{status:204,headers:{"Cache-Control":"no-store"}});
    const id=body.id as RpcId;
    if(body.params!==undefined&&!isRecord(body.params))return rpcError(id,-32602,"Invalid params");
    if(body.method==="server/discover"){
      return rpcResult(id,{supportedVersions:[MCP_VERSION],capabilities:{tools:{}}});
    }
    if(body.method==="tools/list")return rpcResult(id,{tools:listToolDefinitions()});
    if(body.method!=="tools/call")return rpcError(id,-32601,"Method not found");
    const params=body.params;
    // Caller identity is exclusively the trusted, gateway-injected header.
    // No email fallback, tool arguments, or client-supplied JSON identity accepted.
    const adapter=new WebDavToolAdapter(env?.WEBDAV_ALLOWED_USER_ID,()=>servicesFromEnv(env,fetchClient));
    if(!isRecord(params))return rpcResult(id,await adapter.call(request.headers.get("oai-authenticated-user-id"),undefined));
    const answer=await adapter.call(request.headers.get("oai-authenticated-user-id"),params.name,
      Object.hasOwn(params,"arguments")?params.arguments:{});
    return rpcResult(id,answer);
  };
}
const handle=createSitesMcpHandler();
export default {fetch:handle};
