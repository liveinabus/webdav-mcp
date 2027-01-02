import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { WebDavSearchService, type SearchLimits } from "../src/service/search-service.ts";
import { WebDavReadService } from "../src/service/read-service.ts";
import { WebDavTransport } from "../src/webdav/transport.ts";
import { MOCK_ORIGIN, MOCK_USERNAME, MOCK_PASSWORD } from "./fixtures/mock-webdav.ts";
import { mockText, statefulWebDav, type MockResource } from "./fixtures/stateful-webdav.ts";

const base={baseUrl:MOCK_ORIGIN+"/dav/",root:"/vault/",username:MOCK_USERNAME,password:MOCK_PASSWORD};
const folder:MockResource={kind:"folder"};
const fail=(code:string)=>({code,message:code});
async function fixture(t:TestContext,initial:Record<string,MockResource>,limits:Partial<SearchLimits>={},
    intercept?:Parameters<typeof statefulWebDav>[1]){
  const f=await statefulWebDav(initial,intercept);
  t.after(()=>f.close());
  const transport=new WebDavTransport(base,f.fetchClient);
  const reader=new WebDavReadService(transport);
  return {...f,transport,reader,search:new WebDavSearchService(reader,limits)};
}
const reads=(f:{requests:{method:string;path:string}[]})=>f.requests.filter(x=>x.method==="GET").map(x=>x.path);
const directories=(f:{requests:{method:string;path:string}[]})=>f.requests.filter(x=>x.method==="PROPFIND").map(x=>x.path);

test("default both mode finds filenames and Markdown contents in nested folders without redundant GET",async t=>{
  const f=await fixture(t,{
    "Research":folder,"Research/Engineering":folder,"Research/Engineering/Machines.md":mockText("Ideas for AGRICULTURE"),
    "Agriculture.md":mockText("not read"),
    "Research/Observation.txt":mockText("first line\r\nAgriculture is changing.\r\nlast"),
    "Research/No.md":mockText("unrelated"),
    "Research/photo.png":{kind:"file",body:Buffer.from([0xff]),contentType:"image/png"},
  });
  const result=await f.search.searchFiles({query:"agriculture"});
  assert.equal(result.complete,true);
  assert.deepEqual(result.incompleteReasons,[]);
  assert.deepEqual(result.matches,[
    {path:"Agriculture.md",matchedBy:"name"},
    {path:"Research/Observation.txt",matchedBy:"content",line:2,preview:"Agriculture is changing."},
    {path:"Research/Engineering/Machines.md",matchedBy:"content",line:1,preview:"Ideas for AGRICULTURE"},
  ]);
  assert.equal(result.untrustedData,true);
  assert.deepEqual(directories(f),["/dav/vault/","/dav/vault/Research/","/dav/vault/Research/Engineering/"]);
  assert.equal(reads(f).length,3);
  assert.ok(!reads(f).includes("/dav/vault/Agriculture.md"));
  assert.ok(f.requests.every(r=>r.method==="GET"||r.method==="PROPFIND"));
  assert.ok(f.requests.filter(r=>r.method==="PROPFIND").every(r=>r.headers.depth==="1"));
});
test("name mode uses basename only and no GET calls",async t=>{
  const f=await fixture(t,{"Ideas":folder,"Ideas/Unrelated.md":mockText("agriculture"),
    "Ideas/Agriculture.txt":mockText("not read"),"Agriculture.png":mockText("binary filename")});
  const r=await f.search.searchFiles({query:"agriculture",mode:"name"});
  assert.deepEqual(r.matches,[{path:"Ideas/Agriculture.txt",matchedBy:"name"}]);
  assert.equal(r.complete,true);
  assert.equal(r.stats.reads,0);
  assert.deepEqual(reads(f),[]);
  assert.deepEqual((await f.search.searchFiles({query:"Ideas",mode:"name"})).matches,[]);
});
test("content mode ignores filename and uses case-insensitive literal matching",async t=>{
  const f=await fixture(t,{"Agriculture.md":mockText("unrelated"),"note.md":mockText("AGRICULTURE")});
  const r=await f.search.searchFiles({query:" Agriculture ",mode:"content"});
  assert.deepEqual(r.matches,[{path:"note.md",matchedBy:"content",line:1,preview:"AGRICULTURE"}]);
  assert.equal(r.stats.reads,2);
});
test("scoped search never lists outside the requested folder and depth is relative to scope",async t=>{
  const f=await fixture(t,{"A":folder,"A/B":folder,"A/B/target deep.md":mockText("x"),
    "A/target.md":mockText("x"),"Other":folder,"Other/target.md":mockText("x")},{maxDepth:0});
  const r=await f.search.searchFiles({query:"target",folder:"A",mode:"name"});
  assert.deepEqual(r.matches,[{path:"A/target.md",matchedBy:"name"}]);
  assert.equal(r.complete,false);
  assert.deepEqual(r.incompleteReasons,["depth_limit"]);
  assert.deepEqual(directories(f),["/dav/vault/A/"]);
});
test("hidden files and hidden folders intentionally excluded, no request for Obsidian config",async t=>{
  const f=await fixture(t,{".obsidian":folder,".obsidian/target.md":mockText("target"),
    ".trash":folder,".trash/target.md":mockText("target"),".git":folder,".git/target.md":mockText("target"),
    ".target.md":mockText("target"),"normal":folder,"normal/.private":folder,
    "normal/.private/target.md":mockText("target"),"normal/target.md":mockText("target")});
  const r=await f.search.searchFiles({query:"target"});
  assert.deepEqual(r.matches,[{path:"normal/target.md",matchedBy:"name"}]);
  assert.equal(r.complete,true);
  assert.equal(r.stats.excluded,5);
  assert.deepEqual(directories(f),["/dav/vault/","/dav/vault/normal/"]);
  await assert.rejects(f.search.searchFiles({query:"target",folder:".obsidian"}),fail("EXCLUDED_PATH"));
  await assert.rejects(f.search.searchFiles({query:"target",folder:"normal/.private"}),fail("EXCLUDED_PATH"));
});
test("Unicode NFC matching handles composed and decomposed spellings and preserves relative path",async t=>{
  const f=await fixture(t,{"Cafe\u0301.md":mockText("other"),"note.txt":mockText("CAFÉ 🥚\r\n日本語")});
  const r=await f.search.searchFiles({query:"café"});
  assert.deepEqual(r.matches,[
    {path:"Cafe\u0301.md",matchedBy:"name"},{path:"note.txt",matchedBy:"content",line:1,preview:"CAFÉ 🥚"},
  ]);
  assert.equal((await f.search.searchFiles({query:"日本語"})).matches[0].path,"note.txt");
});
test("regular expression metacharacters treated literally",async t=>{
  const f=await fixture(t,{"other.md":mockText("aaaa idea"),"literal.md":mockText("C++ [idea].* (a|b) \\")});
  for(const q of ["C++","[idea].*","(a|b)","\\"]){
    const r=await f.search.searchFiles({query:q,mode:"content"});
    assert.deepEqual(r.matches.map(x=>x.path),["literal.md"]);
  }
});
test("no matches in fully searched scope is complete",async t=>{
  const f=await fixture(t,{"note.md":mockText("text")});
  const r=await f.search.searchFiles({query:"missing"});
  assert.deepEqual(r.matches,[]);
  assert.equal(r.complete,true);
});
test("content preview bounded, line number handles CRLF and CR, no entire note returned",async t=>{
  const f=await fixture(t,{"note.md":mockText("one\r\ntwo\r"+"🥚".repeat(200)+"TARGET"+"🥚".repeat(200)+"\nlast")});
  const r=await f.search.searchFiles({query:"target",mode:"content"});
  const hit=r.matches[0];
  assert.equal(hit.line,3);
  assert.ok(hit.preview!.includes("TARGET"));
  assert.ok(hit.preview!.length<=240);
  assert.ok(hit.preview!.startsWith("…"));
  assert.ok(hit.preview!.endsWith("…"));
  assert.ok(hit.preview!.isWellFormed());
  assert.ok(!JSON.stringify(r).includes("last"));
});
test("directory traversal sorts provider entries and remains breadth-first",async t=>{
  const f=await fixture(t,{"Z":folder,"A":folder,"Z/target.md":mockText("t"),"A/target.md":mockText("t"),
    "z-target.md":mockText("t"),"a-target.md":mockText("t")});
  const r=await f.search.searchFiles({query:"target",mode:"name"});
  assert.deepEqual(r.matches.map(x=>x.path),["a-target.md","z-target.md","A/target.md","Z/target.md"]);
});
test("directory count bounded and reported incomplete",async t=>{
  const f=await fixture(t,{"A":folder,"B":folder,"A/x.md":mockText("x"),"B/x.md":mockText("x")},{maxDirectories:2});
  const r=await f.search.searchFiles({query:"x",mode:"name"});
  assert.deepEqual(r.incompleteReasons,["directory_limit"]);
  assert.deepEqual(directories(f),["/dav/vault/","/dav/vault/A/"]);
  assert.equal(r.stats.directories,2);
});
test("entry limit counts folders and unsupported files",async t=>{
  const f=await fixture(t,{"A":folder,"B.png":mockText("x"),"C.md":mockText("x")},{maxEntries:2});
  const r=await f.search.searchFiles({query:"x",mode:"name"});
  assert.equal(r.complete,false);
  assert.deepEqual(r.incompleteReasons,["entry_limit"]);
  assert.equal(r.stats.entries,2);
  assert.deepEqual(directories(f),["/dav/vault/"]);
});
test("file count limit caps candidates regardless of match",async t=>{
  const f=await fixture(t,{"a.md":mockText("x"),"b.md":mockText("x"),"c.md":mockText("x")},{maxFiles:1});
  const r=await f.search.searchFiles({query:"x"});
  assert.deepEqual(r.incompleteReasons,["file_limit"]);
  assert.equal(r.stats.files,1);
  assert.equal(r.stats.reads,1);
});
test("read limit does not prevent subsequent filename matches in both mode",async t=>{
  const f=await fixture(t,{"a.md":mockText("target"),"b.md":mockText("target"),"target.md":mockText("x")},{maxReads:1});
  const r=await f.search.searchFiles({query:"target"});
  assert.deepEqual(r.matches.map(x=>x.path),["a.md","target.md"]);
  assert.deepEqual(r.incompleteReasons,["read_limit"]);
  assert.equal(r.stats.reads,1);
});
test("known file size above max skipped without GET or byte charge",async t=>{
  const f=await fixture(t,{"a.md":mockText("oversized"),"b.md":mockText("x")},{maxFileBytes:3});
  const r=await f.search.searchFiles({query:"x",mode:"content"});
  assert.deepEqual(r.incompleteReasons,["file_size_limit"]);
  assert.deepEqual(reads(f),["/dav/vault/b.md"]);
  assert.equal(r.stats.contentBytesCharged,1);
});
test("aggregate budget skips large files, continues smaller ones, and never exceeds limit",async t=>{
  const f=await fixture(t,{"a.md":mockText("xxx"),"b.md":mockText("xxxx"),"c.md":mockText("x")},{maxContentBytes:4});
  const r=await f.search.searchFiles({query:"x",mode:"content"});
  assert.deepEqual(r.matches.map(x=>x.path),["a.md","c.md"]);
  assert.deepEqual(r.incompleteReasons,["content_budget"]);
  assert.equal(r.stats.contentBytesCharged,4);
  assert.deepEqual(reads(f),["/dav/vault/a.md","/dav/vault/c.md"]);
});
test("stale advertised size cannot bypass stream byte cap; failed attempt reserves allowance",async t=>{
  const f=await fixture(t,{"a.md":mockText("x"),"b.md":mockText("x")},{maxContentBytes:4},(req,_state,res)=>{
    if(req.method==="GET"&&req.path.endsWith("a.md")){
      res.writeHead(200,{"Content-Type":"text/markdown"});
      res.write("123");res.end("456789");
      return true;
    }
  });
  const r=await f.search.searchFiles({query:"x",mode:"content"});
  assert.deepEqual(r.incompleteReasons,["content_budget"]);
  assert.deepEqual(r.matches,[]);
  assert.equal(r.stats.contentBytesCharged,4);
  assert.deepEqual(reads(f),["/dav/vault/a.md"]);
});
test("result count limit stops traversal immediately, conservative incomplete flag",async t=>{
  const f=await fixture(t,{"a-target.md":mockText("x"),"b-target.md":mockText("x"),"Child":folder,"Child/target.md":mockText("x")});
  const r=await f.search.searchFiles({query:"target",maxResults:1});
  assert.equal(r.matches.length,1);
  assert.deepEqual(r.incompleteReasons,["result_limit"]);
  assert.deepEqual(directories(f),["/dav/vault/"]);
});
test("serialized result character cap prevents oversized output",async t=>{
  const f=await fixture(t,{["target-"+"a".repeat(100)+".md"]:mockText("x")},{maxResultChars:25});
  const r=await f.search.searchFiles({query:"target",mode:"name"});
  assert.deepEqual(r.matches,[]);
  assert.deepEqual(r.incompleteReasons,["result_size_limit"]);
});
test("unknown/invalid text files are reported incomplete, failed reads charged conservatively",async t=>{
  const f=await fixture(t,{"bad.md":{kind:"file",body:Buffer.from([0xff]),contentType:"application/octet-stream"},
    "good.md":mockText("x")},{maxFileBytes:8,maxContentBytes:16});
  const r=await f.search.searchFiles({query:"x",mode:"content"});
  assert.deepEqual(r.incompleteReasons,["file_unavailable"]);
  assert.deepEqual(r.matches.map(x=>x.path),["good.md"]);
  assert.equal(r.stats.contentBytesCharged,9);
});
test("explicit wrong MIME excluded even with a supported file extension",async t=>{
  const f=await fixture(t,{"target.md":{kind:"file",body:Buffer.from("target"),contentType:"image/png"}});
  const r=await f.search.searchFiles({query:"target"});
  assert.equal(r.complete,true);
  assert.equal(r.stats.excluded,1);
  assert.equal(r.stats.reads,0);
  assert.deepEqual(r.matches,[]);
});
test("nested disappeared or inaccessible folder and file reported incomplete",async t=>{
  const f=await fixture(t,{"A":folder,"a.md":mockText("x"),"b.md":mockText("x")},{maxFileBytes:8,maxContentBytes:16},(req,_state,res)=>{
    if(req.path.endsWith("/A/") || req.path.endsWith("a.md")){res.writeHead(403).end();return true;}
  });
  const r=await f.search.searchFiles({query:"x",mode:"content"});
  assert.deepEqual(r.incompleteReasons,["file_unavailable","directory_unavailable"]);
  assert.deepEqual(r.matches.map(x=>x.path),["b.md"]);
});
test("root denied is an error rather than empty successful search",async t=>{
  const f=await fixture(t,{}, {},(_req,_state,res)=>{res.writeHead(403).end();return true;});
  await assert.rejects(f.search.searchFiles({query:"x"}),fail("ACCESS_DENIED"));
});
test("malicious DAV href aborts search and prevents further requests",async t=>{
  const f=await fixture(t,{}, {},(_req,_state,res)=>{
    res.writeHead(207).end('<D:multistatus xmlns:D="DAV:"><D:response><D:href>/dav/vault/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response><D:response><D:href>https://outside.invalid/secret.md</D:href><D:propstat><D:prop><D:resourcetype/></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>');
    return true;
  });
  await assert.rejects(f.search.searchFiles({query:"x"}),fail("INVALID_HREF"));
  assert.equal(f.requests.length,1);
});
test("deadline aborts in-flight streamed GET and does not continue traversal",async t=>{
  const f=await fixture(t,{"a.md":mockText("x"),"b.md":mockText("x")},{timeoutMs:1000},(req,_state,res)=>{
    if(req.method==="GET"){res.writeHead(200,{"Content-Type":"text/markdown"});res.write("partial");return true;}
  });
  const r=await f.search.searchFiles({query:"x",mode:"content"});
  assert.equal(r.complete,false);
  assert.deepEqual(r.incompleteReasons,["deadline"]);
  assert.deepEqual(reads(f),["/dav/vault/a.md"]);
  assert.equal(r.stats.reads,1);
});
test("deadline also aborts root PROPFIND",async()=>{
  let calls=0;
  const transport=new WebDavTransport(base,async(_url,init)=>{
    calls++;
    await new Promise<void>((_resolve,reject)=>init.signal!.addEventListener("abort",()=>reject(Error("private")),{once:true}));
    return new Response(null,{status:207});
  });
  const search=new WebDavSearchService(new WebDavReadService(transport),{timeoutMs:20});
  const r=await search.searchFiles({query:"x"});
  assert.deepEqual(r.incompleteReasons,["deadline"]);
  assert.equal(calls,1);
});
test("invalid search options rejected before network",async()=>{
  let calls=0;
  const search=new WebDavSearchService(new WebDavReadService(new WebDavTransport(base,async()=>{calls++;return new Response();})));
  await assert.rejects(search.searchFiles(null as unknown as Parameters<typeof search.searchFiles>[0]),fail("INVALID_SEARCH"));
  for(const query of ["","  ","a".repeat(257),"x\n","x\u0000","\ud800",null]){
    await assert.rejects(search.searchFiles({query:query as string}),fail("INVALID_SEARCH"));
  }
  await assert.rejects(search.searchFiles({query:"x",mode:"regex" as "name"}),fail("INVALID_SEARCH"));
  for(const n of [0,26,1.5,Infinity]) await assert.rejects(search.searchFiles({query:"x",maxResults:n}),fail("INVALID_SEARCH"));
  await assert.rejects(search.searchFiles({query:"x",folder:""}),fail("INVALID_SEARCH"));
  await assert.rejects(search.searchFiles({query:"x",folder:"https://outside.invalid"}),fail("INVALID_PATH"));
  assert.equal(calls,0);
});
test("invalid admin search limits rejected",()=>{
  const reader=new WebDavReadService(new WebDavTransport(base,async()=>{assert.fail("must not fetch");}));
  for(const limits of [{maxDepth:-1},{maxDepth:21},{maxReads:0},{maxContentBytes:Infinity},{maxResults:101},{timeoutMs:60001}]){
    assert.throws(()=>new WebDavSearchService(reader,limits),{message:"INVALID_SEARCH_LIMIT"});
  }
});
test("read transport honors pre-aborted signals and per-read cap",async()=>{
  let calls=0;
  const transport=new WebDavTransport(base,async()=>{calls++;return new Response("abc");});
  const reader=new WebDavReadService(transport);
  const controller=new AbortController();controller.abort();
  await assert.rejects(reader.listFiles(null,controller.signal),fail("CANCELLED"));
  await assert.rejects(reader.readFile("a.md",{signal:controller.signal}),fail("CANCELLED"));
  assert.equal(calls,0);
  await assert.rejects(reader.readFile("a.md",{maxBytes:2}),fail("FILE_TOO_LARGE"));
  assert.equal((await reader.readFile("a.md",{maxBytes:3})).content,"abc");
});
