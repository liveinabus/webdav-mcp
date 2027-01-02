import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { WebDavReadService } from "../src/service/read-service.ts";
import { WebDavTransport } from "../src/webdav/transport.ts";
import { WebDavPathPolicy } from "../src/policy/path-policy.ts";
import { parseMultistatus } from "../src/webdav/multistatus.ts";
import { mockWebDav, MOCK_ORIGIN, MOCK_USERNAME, MOCK_PASSWORD, type Handler } from "./fixtures/mock-webdav.ts";

const base = {baseUrl:MOCK_ORIGIN + "/dav/",root:"/vault/",username:MOCK_USERNAME,password:MOCK_PASSWORD};
const utf8 = (text: string) => new TextEncoder().encode(text);
const root = "/dav/vault/";
const xml = (s: string) => '<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">' + s + "</D:multistatus>";
const esc = (s: string) => s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
const propstat = (props:string, status="200 OK") =>
  "<D:propstat><D:prop>" + props + "</D:prop><D:status>HTTP/1.1 " + status + "</D:status></D:propstat>";
const folder = "<D:resourcetype><D:collection/></D:resourcetype>";
const file = "<D:resourcetype/>";
const response = (href:string, props:string, extra="") =>
  "<D:response><D:href>" + esc(href) + "</D:href>" + propstat(props) + extra + "</D:response>";
const fail = (code:string) => ({name:"ReadServiceError",code,message:code});

async function fixture(t:TestContext, handler:Handler, limits: {maxFileBytes?:number;maxEntries?:number}={}) {
  const server = await mockWebDav(handler);
  t.after(() => server.close());
  return {...server,service:new WebDavReadService(new WebDavTransport(base, server.fetchClient), limits)};
}
function xmlService(body:string, limits: {maxEntries?:number} = {}) {
  return new WebDavReadService(new WebDavTransport(base, async () =>
    new Response(body,{status:207,headers:{"Content-Type":"application/xml"}})), limits);
}

test("list root over real loopback PROPFIND, omit self from entries, preserve names and metadata", async t => {
  const data = xml(
    response(root,folder) +
    response(MOCK_ORIGIN + root + "Ideas%20%26%20Notes/",folder) +
    response(root+"%C3%86gg%20%F0%9F%A5%9A.md",file +
      '<D:getetag>&quot;v1&quot;</D:getetag><D:getcontentlength>24</D:getcontentlength>'+
      '<D:getcontenttype>text/markdown</D:getcontenttype><D:getlastmodified>Wed, 01 Jan 2025 00:00:00 GMT</D:getlastmodified>') +
    response(root+"photo.jpg",file,propstat("<D:getetag/>","404 Not Found")),
  );
  const f = await fixture(t, (req,res) => {
    assert.equal(req.method,"PROPFIND");
    assert.equal(req.headers.depth,"1");
    res.writeHead(207,{"Content-Type":"application/xml"}).end(data);
  });
  const result = await f.service.listFiles();
  assert.equal(result.directory.path,"");
  assert.equal(result.directory.kind,"folder");
  assert.deepEqual(result.entries.map(e=>[e.path,e.kind]),[["Ideas & Notes","folder"],["Ægg 🥚.md","file"],["photo.jpg","file"]]);
  assert.deepEqual(result.entries[1],{
    path:"Ægg 🥚.md",kind:"file",size:24,etag:'"v1"',contentType:"text/markdown",lastModified:"2025-01-01T00:00:00.000Z",
  });
  assert.equal(result.entries[2].etag,null);
  assert.ok(!JSON.stringify(result).includes(MOCK_ORIGIN));
});

test("namespace-aware DAV parser accepts default namespace and alternate prefixes; ignores foreign properties", async () => {
  const body = '<multistatus xmlns="DAV:" xmlns:x="urn:other" xmlns:z="DAV:">'+
    '<z:response><z:href>/dav/vault/a.md</z:href><propstat><prop><resourcetype/>'+
    '<x:getetag>wrong</x:getetag><z:getetag><![CDATA[W/"v1"]]></z:getetag>'+
    '<getcontentlength>0</getcontentlength></prop><status>HTTP/2 200 OK</status></propstat>'+
    '</z:response></multistatus>';
  const metadata = await xmlService(body).getFileMetadata("a.md");
  assert.equal(metadata.etag,'W/"v1"');
  assert.equal(metadata.size,0);
});

test("nested folder listing accepts server self href without trailing slash", async t => {
  const f = await fixture(t,(req,res)=>{
    assert.equal(req.path,root+"Ideas/");
    res.writeHead(207).end(xml(response(root+"Ideas",folder)+response(root+"Ideas/note.md",file)));
  });
  assert.deepEqual((await f.service.listFiles("Ideas")).entries.map(e=>e.path),["Ideas/note.md"]);
});

test("metadata uses depth 0 and allows explicit folder slash", async t => {
  const f = await fixture(t,(req,res)=>{
    assert.equal(req.headers.depth,"0");
    res.writeHead(207).end(xml(response(req.path,req.path.endsWith("/")?folder:file)));
  });
  assert.equal((await f.service.getFileMetadata("note.md")).kind,"file");
  assert.equal((await f.service.getFileMetadata("Ideas",true)).kind,"folder");
  assert.deepEqual(f.requests.map(r=>r.path),[root+"note.md",root+"Ideas/"]);
});

test("root and decoded path hrefs normalize equivalent percent encodings safely",()=>{
  const policy = new WebDavPathPolicy(base);
  assert.equal(policy.relativePathFromHref(root),"");
  assert.equal(policy.relativePathFromHref(root.slice(0,-1)),"");
  assert.equal(policy.relativePathFromHref(MOCK_ORIGIN + root + "%61%2emd"),"a.md");
  assert.equal(policy.relativePathFromHref(root+"a%23b%3f.md"),"a#b?.md");
  assert.equal(policy.relativePathFromHref(root+"%E6%97%A5%E6%9C%AC.md"),"日本.md");
});

for (const href of [
  "https://outside.invalid/dav/vault/a.md","http://webdav.example.invalid/dav/vault/a.md",
  "/dav/vault-other/a.md","/dav/vault/../private/a.md","/dav/vault/%2e%2e/private.md",
  "/dav/vault/%252e%252e/private.md","/dav/vault/a%2fb.md","/dav/vault/a%5cb.md",
  "/dav/vault/a%25b.md","/dav/vault/a.md?x=1","/dav/vault/a.md#fragment",
  "//webdav.example.invalid/dav/vault/a.md","a.md","/dav/vault//a.md",
  "https://user:secret@webdav.example.invalid/dav/vault/a.md",
  "/dav/vault/%FF.md","/dav/vault/a b.md","/dav/vault/a%00.md",
  "/dav/vault/．．/private.md",
]) {
  test("unsafe server href fails without another request: "+href, async ()=>{
    let count=0;
    const transport=new WebDavTransport(base,async ()=>{
      count++;return new Response(xml(response(root,folder)+response(href,file)),{status:207});
    });
    await assert.rejects(new WebDavReadService(transport).listFiles(),{name:"PathPolicyError",code:"INVALID_HREF",message:"INVALID_HREF"});
    assert.equal(count,1);
  });
}
test("href errors do not expose server-provided secret text",async()=>{
  const body=xml(response(root,folder)+response("https://outside.invalid/private-secret",file));
  await assert.rejects(xmlService(body).listFiles(), (error:unknown)=>{
    assert.ok(error instanceof Error);assert.equal(error.message,"INVALID_HREF");return true;
  });
});

for (const [name,body,path,action,code] of [
  ["duplicate canonical href",xml(response(root,folder)+response(root+"a.md",file)+response(root+"%61.md",file)),null,"list","INVALID_DAV_RESPONSE"],
  ["deep descendant",xml(response(root,folder)+response(root+"a/b.md",file)),null,"list","INVALID_DAV_RESPONSE"],
  ["sibling within root",xml(response(root+"Ideas/",folder)+response(root+"Other/a.md",file)),"Ideas","list","INVALID_DAV_RESPONSE"],
  ["missing self",xml(response(root+"a.md",file)),null,"list","INVALID_DAV_RESPONSE"],
  ["file instead of directory",xml(response(root+"a.md",file)),"a.md","list","NOT_DIRECTORY"],
  ["wrong metadata target",xml(response(root+"b.md",file)),"a.md","get","INVALID_DAV_RESPONSE"],
  ["multiple depth zero results",xml(response(root+"a.md",file)+response(root+"b.md",file)),"a.md","get","INVALID_DAV_RESPONSE"],
] as const) {
  test(name,async()=>{
    const service=xmlService(body);
    await assert.rejects(action==="list"?service.listFiles(path):service.getFileMetadata(path),fail(code));
  });
}
test("empty directory lists zero children",async()=>{
  assert.deepEqual((await xmlService(xml(response(root,folder))).listFiles()).entries,[]);
});
test("listing limit fails rather than silently returning partial data",async()=>{
  const service=xmlService(xml(response(root,folder)+response(root+"a.md",file)+response(root+"b.md",file)),{maxEntries:1});
  await assert.rejects(service.listFiles(),fail("TOO_MANY_ENTRIES"));
});

test("failed optional properties do not override a successful property",async()=>{
  const body=xml(response(root+"a.md",file+'<D:getetag>"good"</D:getetag>',propstat('<D:getetag>"bad"</D:getetag><D:getcontentlength/>',"404 Not Found")));
  const m=await xmlService(body).getFileMetadata("a.md");
  assert.equal(m.etag,'"good"');assert.equal(m.size,null);
});
test("response-level error mapped without returning partial listing",async()=>{
  const denied='<D:response><D:href>'+root+'restricted.md</D:href><D:status>HTTP/1.1 403 Forbidden</D:status></D:response>';
  await assert.rejects(xmlService(xml(response(root,folder)+denied)).listFiles(),{...fail("DAV_ENTRY_ERROR"),status:403});
});
test("not found response status",async()=>{
  const body=xml('<D:response><D:href>'+root+'a.md</D:href><D:status>HTTP/1.1 404 Not Found</D:status></D:response>');
  await assert.rejects(xmlService(body).getFileMetadata("a.md"),{...fail("NOT_FOUND"),status:404});
});

for (const [name,body] of [
  ["invalid XML","<D:multistatus xmlns:D='DAV:'>"],
  ["wrong namespace","<multistatus xmlns='not-dav'><response/></multistatus>"],
  ["DTD and external entity",'<!DOCTYPE m [<!ENTITY x SYSTEM "https://outside.invalid/private">]><multistatus xmlns="DAV:">&x;</multistatus>'],
  ["internal entity expansion",'<!DOCTYPE m [<!ENTITY x "expanded">]><multistatus xmlns="DAV:">&x;</multistatus>'],
  ["unknown entity",xml("<D:response>&unknown;</D:response>")],
  ["non UTF-8 declaration",'<?xml version="1.0" encoding="ISO-8859-1"?><multistatus xmlns="DAV:"/>'],
  ["multiple document roots",xml(response(root,folder))+"<other/>"],
  ["missing href",xml("<D:response>"+propstat(file)+"</D:response>")],
  ["duplicate href",xml("<D:response><D:href>"+root+"a.md</D:href><D:href>"+root+"b.md</D:href>"+propstat(file)+"</D:response>")],
  ["nested href",xml("<D:response><D:href><D:x/></D:href>"+propstat(file)+"</D:response>")],
  ["missing resource type",xml(response(root+"a.md","<D:getetag/>"))],
  ["foreign resource type",xml(response(root+"a.md","<x:resourcetype xmlns:x='urn:fake'/>"))],
  ["duplicate successful metadata",xml(response(root+"a.md",file+"<D:getetag/><D:getetag/>"))],
  ["two successful groups same property",xml(response(root+"a.md",file,propstat(file)))],
  ["invalid propstat status",xml("<D:response><D:href>"+root+"a.md</D:href>"+propstat(file,"BOGUS")+"</D:response>")],
  ["invalid length",xml(response(root+"a.md",file+"<D:getcontentlength>NaN</D:getcontentlength>"))],
  ["huge numeric length",xml(response(root+"a.md",file+"<D:getcontentlength>999999999999999999999</D:getcontentlength>"))],
  ["empty multistatus",xml("")],
  ["excess nesting",xml("<D:x>".repeat(33)+"</D:x>".repeat(33))],
  ["excess text",xml("<D:x>"+"x".repeat(65537)+"</D:x>")],
  ["excess nodes",xml("<D:x/>".repeat(30001))],
] as const) {
  test("rejects "+name,()=>assert.throws(()=>parseMultistatus(utf8(body)),fail("INVALID_DAV_RESPONSE")));
}
test("XML byte limit and malformed UTF-8 rejected",()=>{
  assert.throws(()=>parseMultistatus(new Uint8Array(4*1024*1024+1)),fail("INVALID_DAV_RESPONSE"));
  assert.throws(()=>parseMultistatus(new Uint8Array([0xc3,0x28])),fail("INVALID_DAV_RESPONSE"));
});
test("XML response count bounded",()=>{
  assert.throws(()=>parseMultistatus(utf8(xml("<D:response/>".repeat(1002)))),fail("TOO_MANY_ENTRIES"));
});
test("parser never includes XML error text",()=>{
  assert.throws(()=>parseMultistatus(utf8("<private-secret")),fail("INVALID_DAV_RESPONSE"));
});

test("read exact UTF-8 with BOM, CRLF, frontmatter, wikilinks and ETag",async t=>{
  const text="\uFEFF---\r\ntitle: Ægg 🥚\r\n---\r\n[[Related note]]\r\n";
  const f=await fixture(t,(req,res)=>{
    assert.equal(req.method,"GET");
    res.writeHead(200,{"Content-Type":"text/markdown; charset=UTF-8",ETag:'"v9"'}).end(text);
  });
  const result=await f.service.readFile("Ideas/note.MD");
  assert.equal(result.content,text);
  assert.equal(result.size,utf8(text).length);
  assert.equal(result.etag,'"v9"');
  assert.equal(result.path,"Ideas/note.MD");
  assert.equal(f.requests[0].path,root+"Ideas/note.MD");
});
test("read absent MIME or generic binary MIME only when valid UTF-8 text",async()=>{
  for(const headers of [{}, {"Content-Type":"application/octet-stream"}, {"Content-Type":"text/plain; charset=\"utf-8\""}] as HeadersInit[]){
    const service=new WebDavReadService(new WebDavTransport(base,async()=>new Response(utf8("hello"),{headers})));
    assert.equal((await service.readFile("note.txt")).content,"hello");
  }
});
test("unsupported file extensions denied before GET",async()=>{
  const service=new WebDavReadService(new WebDavTransport(base,async()=>{assert.fail("must not fetch");}));
  for(const path of ["image.png","notes.pdf","note","note.md.exe",""]) await assert.rejects(service.readFile(path),fail("UNSUPPORTED_FILE_TYPE"));
});
for (const type of ["text/html","image/png","application/pdf","text/plain; charset=iso-8859-1","text/plain; charset="]) {
  test("explicit unsupported type: "+type,async()=>{
    const service=new WebDavReadService(new WebDavTransport(base,async()=>new Response("text",{headers:{"Content-Type":type}})));
    await assert.rejects(service.readFile("note.md"),fail("UNSUPPORTED_FILE_TYPE"));
  });
}
test("invalid UTF-8 or binary controls rejected",async()=>{
  for (const bytes of [new Uint8Array([0xc3,0x28]),utf8("hello\u0000world"),utf8("x\u001b")]){
    const service=new WebDavReadService(new WebDavTransport(base,async()=>new Response(bytes)));
    await assert.rejects(service.readFile("note.md"),fail("INVALID_TEXT"));
  }
});
test("file limit measured in bytes, exact boundary accepted",async()=>{
  const service=new WebDavReadService(new WebDavTransport(base,async()=>new Response(utf8("🥚"))),{maxFileBytes:3});
  await assert.rejects(service.readFile("note.md"),fail("FILE_TOO_LARGE"));
  const exact=new WebDavReadService(new WebDavTransport(base,async()=>new Response(utf8("🥚"))),{maxFileBytes:4});
  assert.equal((await exact.readFile("note.md")).size,4);
});
test("read returns null for missing ETag, weak ETag only for read",async()=>{
  const service=new WebDavReadService(new WebDavTransport(base,async()=>new Response("note")));
  assert.equal((await service.readFile("note.markdown")).etag,null);
});
test("invalid read limits rejected",()=>{
  const transport=new WebDavTransport(base,async()=>{assert.fail("must not fetch");});
  for (const limits of [{maxEntries:0},{maxEntries:1001},{maxFileBytes:0},{maxFileBytes:5*1024*1024}]) {
    assert.throws(()=>new WebDavReadService(transport,limits),{message:"INVALID_READ_LIMIT"});
  }
});
