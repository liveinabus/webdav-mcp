import { mockWebDav, MOCK_ORIGIN, MOCK_ROOT, type MockRequest, type Handler } from "./mock-webdav.ts";

export type MockResource =
  | {kind:"folder"; etag?:string}
  | {kind:"file"; body:Buffer; etag?:string; contentType:string};

export function mockText(content:string, etag?:string):MockResource {
  return {kind:"file",body:Buffer.from(content,"utf-8"),etag,contentType:"text/markdown; charset=utf-8"};
}
const escapeXml = (s:string) => s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
const encodePath = (path:string) => path.split("/").map(encodeURIComponent).join("/");
const pathFromUrl = (url:string) => decodeURIComponent(url.slice(MOCK_ROOT.length).replace(/\/$/,""));
const parent = (path:string) => path.includes("/") ? path.slice(0,path.lastIndexOf("/")) : "";

function davEntry(path:string, resource:MockResource):string {
  const href=MOCK_ROOT+encodePath(path)+(path && resource.kind==="folder"?"/":"");
  const properties=resource.kind==="folder"?"<D:resourcetype><D:collection/></D:resourcetype>":
    "<D:resourcetype/><D:getcontentlength>"+resource.body.length+"</D:getcontentlength><D:getcontenttype>"+
      escapeXml(resource.contentType)+"</D:getcontenttype>";
  return "<D:response><D:href>"+escapeXml(href)+"</D:href><D:propstat><D:prop>"+properties+
    (resource.etag?"<D:getetag>"+escapeXml(resource.etag)+"</D:getetag>":"")+
    "</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>";
}

/** In-memory test provider, not a production WebDAV implementation. */
export async function statefulWebDav(initial:Record<string,MockResource>={},
  intercept?: (request:MockRequest, resources:Map<string,MockResource>, res:Parameters<Handler>[1])=>boolean|void) {
  const resources=new Map<string,MockResource>([["",{kind:"folder"}],...Object.entries(initial)]);
  let version=0;
  const next=()=>'"fixture-'+(++version)+'"';
  const server=await mockWebDav((req,res)=>{
    if(intercept?.(req,resources,res)) return;
    const path=pathFromUrl(req.path);
    const current=resources.get(path);
    const reject=(status:number)=>{res.writeHead(status).end();};
    if (req.method==="PROPFIND") {
      if(!current){reject(404);return;}
      const entries=[davEntry(path,current)];
      if(req.headers.depth==="1"&&current.kind==="folder"){
        for(const [key,item] of resources) if(key!==path&&parent(key)===path&&key!=="") entries.push(davEntry(key,item));
      }
      res.writeHead(207,{"Content-Type":"application/xml"}).end('<D:multistatus xmlns:D="DAV:">'+entries.join("")+"</D:multistatus>");
      return;
    }
    if(req.method==="GET"){
      if(!current){reject(404);return;}
      if(current.kind!=="file"){reject(405);return;}
      res.writeHead(200,{"Content-Type":current.contentType,...(current.etag?{ETag:current.etag}:{})}).end(current.body);
      return;
    }
    if(req.method==="PUT"){
      const create=req.headers["if-none-match"]==="*";
      const update=typeof req.headers["if-match"]==="string";
      if(create===update){reject(400);return;}
      if(create&&current || update&&(!current||current.kind!=="file"||current.etag!==req.headers["if-match"])){
        reject(412);return;
      }
      if(resources.get(parent(path))?.kind!=="folder"){reject(409);return;}
      const etag=next();
      resources.set(path,{kind:"file",body:Buffer.from(req.body),etag,contentType:req.headers["content-type"]??"text/plain"});
      res.writeHead(create?201:204,{ETag:etag}).end();
      return;
    }
    if(req.method==="MKCOL"){
      if(current){reject(405);return;}
      if(resources.get(parent(path))?.kind!=="folder"){reject(409);return;}
      resources.set(path,{kind:"folder"});
      res.writeHead(201).end();
      return;
    }
    if(req.method==="MOVE"){
      const dest=req.headers.destination;
      if(typeof dest!=="string"||!dest.startsWith(MOCK_ORIGIN+MOCK_ROOT)||req.headers.overwrite!=="F"||!req.headers["if-match"]){reject(400);return;}
      const target=pathFromUrl(dest.slice(MOCK_ORIGIN.length));
      if(!current||current.kind!=="file"||current.etag!==req.headers["if-match"]||resources.has(target)){reject(412);return;}
      if(resources.get(parent(target))?.kind!=="folder"){reject(409);return;}
      const etag=next();
      resources.set(target,{...current,etag});
      resources.delete(path);
      res.writeHead(201,{ETag:etag}).end();
      return;
    }
    reject(405);
  });
  return {...server,resources};
}
