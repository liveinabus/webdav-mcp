import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { WebDavWriteService } from "../src/service/write-service.ts";
import { WebDavReadService } from "../src/service/read-service.ts";
import { WebDavTransport } from "../src/webdav/transport.ts";
import { MOCK_ORIGIN, MOCK_USERNAME, MOCK_PASSWORD } from "./fixtures/mock-webdav.ts";
import { mockText, statefulWebDav, type MockResource } from "./fixtures/stateful-webdav.ts";

const base={baseUrl:MOCK_ORIGIN+"/dav/",root:"/vault/",username:MOCK_USERNAME,password:MOCK_PASSWORD};
const fail=(code:string,status?:number)=>({code,message:code,...(status===undefined?{}:{status})});
async function fixture(t:TestContext,initial:Record<string,MockResource>={},intercept?:Parameters<typeof statefulWebDav>[1],maxFileBytes?:number){
  const f=await statefulWebDav(initial,intercept);
  t.after(()=>f.close());
  const transport=new WebDavTransport(base,f.fetchClient);
  return {...f,writer:new WebDavWriteService(transport,{maxFileBytes}),reader:new WebDavReadService(transport)};
}
function content(resource:MockResource|undefined):string|undefined {
  return resource?.kind==="file"?resource.body.toString("utf-8"):undefined;
}
function mutations(f:{requests:{method:string}[]}):string[]{
  return f.requests.filter(r=>["PUT","MKCOL","MOVE"].includes(r.method)).map(r=>r.method);
}

test("create, read, update, reread and move preserve exact Markdown bytes and ETags",async t=>{
  const f=await fixture(t);
  await f.writer.createFolder("Ideas");
  const initial="\uFEFF---\r\ntitle: Ægg 🥚\r\n---\r\n[[Related note]]\r\n";
  const created=await f.writer.createFile("Ideas/Agriculture.md",initial);
  assert.equal(created.operation,"created");
  assert.equal(created.etag,'"fixture-1"');
  assert.equal(created.size,Buffer.byteLength(initial));
  assert.equal(created.requiresRead,false);
  const read=await f.reader.readFile(created.path);
  assert.equal(read.content,initial);
  assert.equal(read.etag,created.etag);
  const updatedText=initial+"## Updated 🥚\r\n";
  const updated=await f.writer.updateFile(created.path,updatedText,read.etag!);
  assert.equal(updated.operation,"updated");
  assert.equal(updated.etag,'"fixture-2"');
  assert.equal((await f.reader.readFile(created.path)).content,updatedText);
  const result=await f.writer.moveFile(created.path,"Agriculture.markdown",updated.etag!);
  assert.deepEqual(result,{operation:"moved",source:created.path,path:"Agriculture.markdown",status:201,etag:null,requiresRead:true});
  assert.equal(f.resources.has(created.path),false);
  const moved=await f.reader.readFile(result.path);
  assert.equal(moved.content,updatedText);
  assert.equal(moved.etag,'"fixture-3"');
  const put=f.requests.filter(r=>r.method==="PUT");
  assert.equal(put[0].headers["if-none-match"],"*");
  assert.equal(put[0].headers["if-match"],undefined);
  assert.equal(put[1].headers["if-match"],'"fixture-1"');
  assert.equal(put[1].headers["if-none-match"],undefined);
  const move=f.requests.find(r=>r.method==="MOVE")!;
  assert.equal(move.headers["if-match"],'"fixture-2"');
  assert.equal(move.headers.overwrite,"F");
  assert.deepEqual(mutations(f),["MKCOL","PUT","PUT","MOVE"]);
  assert.ok(f.requests.every(r=>r.method!=="DELETE"));
});

test("duplicate create never overwrites existing note, no preflight race",async t=>{
  const f=await fixture(t,{"note.md":mockText("original",'"v1"')});
  await assert.rejects(f.writer.createFile("note.md","replacement"),fail("CONFLICT",412));
  assert.equal(content(f.resources.get("note.md")),"original");
  assert.deepEqual(f.requests.map(r=>r.method),["PUT"]);
});
test("update missing file never creates it",async t=>{
  const f=await fixture(t);
  await assert.rejects(f.writer.updateFile("missing.md","replacement",'"v1"'),fail("NOT_FOUND",404));
  assert.equal(f.resources.has("missing.md"),false);
  assert.deepEqual(mutations(f),[]);
});
test("stale update and move rejected before mutation",async t=>{
  const f=await fixture(t,{"note.md":mockText("original",'"v2"')});
  await assert.rejects(f.writer.updateFile("note.md","replacement",'"v1"'),fail("CONFLICT"));
  await assert.rejects(f.writer.moveFile("note.md","next.md",'"v1"'),fail("CONFLICT"));
  assert.equal(content(f.resources.get("note.md")),"original");
  assert.equal(f.resources.has("next.md"),false);
  assert.deepEqual(mutations(f),[]);
});
test("concurrent update after successful preflight still blocked by If-Match",async t=>{
  const f=await fixture(t,{"note.md":mockText("original",'"v1"')},(req,resources)=>{
    if(req.method==="PUT") resources.set("note.md",mockText("concurrent change",'"v2"'));
  });
  await assert.rejects(f.writer.updateFile("note.md","replacement",'"v1"'),fail("CONFLICT",412));
  assert.equal(content(f.resources.get("note.md")),"concurrent change");
  assert.deepEqual(f.requests.map(r=>r.method),["PROPFIND","GET","PUT"]);
  assert.equal(f.requests.at(-1)?.headers["if-match"],'"v1"');
});
test("concurrent MOVE source change rejected atomically",async t=>{
  const f=await fixture(t,{"note.md":mockText("original",'"v1"')},(req,resources)=>{
    if(req.method==="MOVE") resources.set("note.md",mockText("concurrent",'"v2"'));
  });
  await assert.rejects(f.writer.moveFile("note.md","next.md",'"v1"'),fail("CONFLICT",412));
  assert.equal(content(f.resources.get("note.md")),"concurrent");
  assert.equal(f.resources.has("next.md"),false);
  assert.deepEqual(mutations(f),["MOVE"]);
});
test("MOVE destination collision preserves both original files",async t=>{
  const f=await fixture(t,{"source.md":mockText("source",'"v1"'),"target.md":mockText("target",'"v2"')});
  await assert.rejects(f.writer.moveFile("source.md","target.md",'"v1"'),fail("CONFLICT",412));
  assert.equal(content(f.resources.get("source.md")),"source");
  assert.equal(content(f.resources.get("target.md")),"target");
});
test("MOVE destination created during preflight is also preserved",async t=>{
  const f=await fixture(t,{"source.md":mockText("source",'"v1"')},(req,resources)=>{
    if(req.method==="MOVE") resources.set("target.md",mockText("concurrent target",'"v2"'));
  });
  await assert.rejects(f.writer.moveFile("source.md","target.md",'"v1"'),fail("CONFLICT",412));
  assert.equal(content(f.resources.get("source.md")),"source");
  assert.equal(content(f.resources.get("target.md")),"concurrent target");
});
test("MOVE rejects destination folder even with a text extension",async t=>{
  const f=await fixture(t,{"source.md":mockText("source",'"v1"'),"target.md":{kind:"folder"}});
  await assert.rejects(f.writer.moveFile("source.md","target.md",'"v1"'),fail("CONFLICT",412));
  assert.equal(f.resources.get("target.md")?.kind,"folder");
  assert.equal(content(f.resources.get("source.md")),"source");
});
test("MKCOL existing resource is not reported as success or retried",async t=>{
  const f=await fixture(t,{"Ideas":{kind:"folder"},"note.md":mockText("original",'"v1"')});
  await assert.rejects(f.writer.createFolder("Ideas"),fail("FOLDER_CREATE_REJECTED",405));
  await assert.rejects(f.writer.createFolder("note.md"),fail("FOLDER_CREATE_REJECTED",405));
  assert.equal(content(f.resources.get("note.md")),"original");
  assert.equal(f.resources.get("Ideas")?.kind,"folder");
  assert.deepEqual(mutations(f),["MKCOL","MKCOL"]);
});
test("missing parent never creates implicit directories",async t=>{
  const f=await fixture(t,{"source.md":mockText("source",'"v1"')});
  await assert.rejects(f.writer.createFolder("missing/child"),fail("CONFLICT",409));
  await assert.rejects(f.writer.createFile("missing/note.md","note"),fail("CONFLICT",409));
  await assert.rejects(f.writer.moveFile("source.md","missing/note.md",'"v1"'),fail("CONFLICT",409));
  assert.equal(f.resources.has("missing"),false);
  assert.equal(content(f.resources.get("source.md")),"source");
});
test("folder named .md cannot be updated or moved",async t=>{
  const f=await fixture(t,{"folder.md":{kind:"folder"}});
  await assert.rejects(f.writer.updateFile("folder.md","replacement",'"v1"'),fail("NOT_FILE"));
  await assert.rejects(f.writer.moveFile("folder.md","next.md",'"v1"'),fail("NOT_FILE"));
  assert.deepEqual(mutations(f),[]);
});
for(const [name,tag] of [["missing",undefined],["weak",'W/"v1"']] as const){
  test("current "+name+" ETag prevents update and MOVE",async t=>{
    const f=await fixture(t,{"note.md":mockText("note",tag)});
    await assert.rejects(f.writer.updateFile("note.md","new",'"v1"'),fail("ETAG_UNAVAILABLE"));
    await assert.rejects(f.writer.moveFile("note.md","next.md",'"v1"'),fail("ETAG_UNAVAILABLE"));
    assert.deepEqual(mutations(f),[]);
  });
}
test("metadata ETag absent, current strong GET ETag sufficient",async t=>{
  const f=await fixture(t,{"note.md":mockText("note",'"v1"')},(req,_state,res)=>{
    if(req.method==="PROPFIND"){
      res.writeHead(207).end('<D:multistatus xmlns:D="DAV:"><D:response><D:href>/dav/vault/note.md</D:href><D:propstat><D:prop><D:resourcetype/></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>');
      return true;
    }
  });
  assert.equal((await f.writer.updateFile("note.md","new",'"v1"')).operation,"updated");
});
test("change between metadata and GET rejected",async t=>{
  const f=await fixture(t,{"note.md":mockText("note",'"v1"')},(req,resources)=>{
    if(req.method==="GET") resources.set("note.md",mockText("changed",'"v2"'));
  });
  await assert.rejects(f.writer.updateFile("note.md","replacement",'"v1"'),fail("CONFLICT"));
  assert.deepEqual(mutations(f),[]);
});
test("binary data disguised as Markdown cannot be updated or moved",async t=>{
  const f=await fixture(t,{"note.md":{kind:"file",body:Buffer.from([0xff,0x00]),etag:'"v1"',contentType:"application/octet-stream"}});
  await assert.rejects(f.writer.updateFile("note.md","replacement",'"v1"'),fail("INVALID_TEXT"));
  await assert.rejects(f.writer.moveFile("note.md","next.md",'"v1"'),fail("INVALID_TEXT"));
  assert.deepEqual(mutations(f),[]);
});
test("metadata MIME disallows writing/moving existing non-text file",async t=>{
  const f=await fixture(t,{"note.md":{kind:"file",body:Buffer.from("text"),etag:'"v1"',contentType:"image/png"}});
  await assert.rejects(f.writer.updateFile("note.md","replacement",'"v1"'),fail("UNSUPPORTED_FILE_TYPE"));
  await assert.rejects(f.writer.moveFile("note.md","next.md",'"v1"'),fail("UNSUPPORTED_FILE_TYPE"));
  assert.deepEqual(mutations(f),[]);
});
test("oversized existing file cannot be replaced or moved",async t=>{
  const f=await fixture(t,{"note.md":mockText("012345",'"v1"')},undefined,3);
  await assert.rejects(f.writer.updateFile("note.md","new",'"v1"'),fail("FILE_TOO_LARGE"));
  await assert.rejects(f.writer.moveFile("note.md","next.md",'"v1"'),fail("FILE_TOO_LARGE"));
  assert.deepEqual(mutations(f),[]);
});
test("invalid inputs rejected before any network call",async()=>{
  let count=0;
  const writer=new WebDavWriteService(new WebDavTransport(base,async()=>{count++;return new Response();}));
  for(const path of ["","/","../out.md","a//b.md","https://other.invalid/note.md","a%2fb.md"]){
    await assert.rejects(writer.createFile(path,"note"));
    await assert.rejects(writer.updateFile(path,"note",'"v1"'));
    await assert.rejects(writer.createFolder(path));
    await assert.rejects(writer.moveFile("source.md",path,'"v1"'));
    await assert.rejects(writer.moveFile(path,"target.md",'"v1"'));
  }
  for(const path of ["binary.png","note","a.md.exe"]){
    await assert.rejects(writer.createFile(path,"note"),fail("UNSUPPORTED_FILE_TYPE"));
    await assert.rejects(writer.updateFile(path,"note",'"v1"'),fail("UNSUPPORTED_FILE_TYPE"));
    await assert.rejects(writer.moveFile(path,"target.md",'"v1"'),fail("UNSUPPORTED_FILE_TYPE"));
    await assert.rejects(writer.moveFile("source.md",path,'"v1"'),fail("UNSUPPORTED_FILE_TYPE"));
  }
  await assert.rejects(writer.moveFile("source.md","source.md",'"v1"'),fail("SAME_PATH"));
  for(const tag of ["", "*",'W/"v1"','"a", "b"','"a"\n',undefined,null]){
    await assert.rejects(writer.updateFile("note.md","note",tag as string),fail("INVALID_ETAG"));
    await assert.rejects(writer.moveFile("source.md","dest.md",tag as string),fail("INVALID_ETAG"));
  }
  for(const data of ["a\u0000b","a\u001bb","\ud800","\udc00",null,42]){
    await assert.rejects(writer.createFile("note.md",data as string),fail("INVALID_TEXT"));
    await assert.rejects(writer.updateFile("note.md",data as string,'"v1"'),fail("INVALID_TEXT"));
  }
  assert.equal(count,0);
});
test("write byte limit checked prior to network, exact boundary and empty allowed",async t=>{
  const f=await fixture(t,{},undefined,4);
  await assert.rejects(f.writer.createFile("note.md","🥚x"),fail("FILE_TOO_LARGE"));
  await assert.rejects(f.writer.updateFile("note.md","12345",'"v1"'),fail("FILE_TOO_LARGE"));
  assert.equal(f.requests.length,0);
  assert.equal((await f.writer.createFile("note.md","🥚")).size,4);
  assert.equal((await f.writer.createFile("empty.txt","")).size,0);
});
for(const tag of [undefined,'W/"v1"','*']){
  test("successful response without usable ETag requires read: "+String(tag),async()=>{
    const writer=new WebDavWriteService(new WebDavTransport(base,async()=>new Response(null,{status:201,headers:tag?{ETag:tag}:{}})));
    const result=await writer.createFile("note.md","note");
    assert.equal(result.etag,null);
    assert.equal(result.requiresRead,true);
  });
}
test("changed content with unchanged returned validator requires a read",async t=>{
  const f=await fixture(t,{"note.md":mockText("old",'"v1"')},(req,resources,res)=>{
    if(req.method==="PUT"){
      resources.set("note.md",mockText("new",'"v1"'));
      res.writeHead(204,{ETag:'"v1"'}).end();
      return true;
    }
  });
  const result=await f.writer.updateFile("note.md","new",'"v1"');
  assert.equal(result.etag,null);assert.equal(result.requiresRead,true);
});
test("same content with unchanged validator is allowed",async t=>{
  const f=await fixture(t,{"note.md":mockText("old",'"v1"')},(req,_resources,res)=>{
    if(req.method==="PUT"){res.writeHead(204,{ETag:'"v1"'}).end();return true;}
  });
  const result=await f.writer.updateFile("note.md","old",'"v1"');
  assert.equal(result.etag,'"v1"');assert.equal(result.requiresRead,false);
});

for(const [status,code] of [[500,"OUTCOME_UNCERTAIN"],[501,"OUTCOME_UNCERTAIN"],[204,"OUTCOME_UNCERTAIN"],[307,"OUTCOME_UNCERTAIN"],[403,"ACCESS_DENIED"],[423,"LOCKED"],[429,"RATE_LIMITED"]] as const){
  test("mutation error "+status+" is reported without retry",async()=>{
    let calls=0;
    const writer=new WebDavWriteService(new WebDavTransport(base,async()=>{calls++;return new Response(null,{status});}));
    await assert.rejects(writer.createFile("note.md","test"),fail(code,status));
    assert.equal(calls,1);
  });
}
test("server may commit then fail; report uncertain and never retry or roll back",async t=>{
  const f=await fixture(t,{},(req,resources,res)=>{
    if(req.method==="PUT"){
      resources.set("note.md",mockText(req.body.toString("utf-8"),'"committed"'));
      res.writeHead(500).end("server failed after commit");
      return true;
    }
  });
  await assert.rejects(f.writer.createFile("note.md","committed"),fail("OUTCOME_UNCERTAIN",500));
  assert.equal(content(f.resources.get("note.md")),"committed");
  assert.deepEqual(mutations(f),["PUT"]);
  assert.equal((await f.reader.readFile("note.md")).etag,'"committed"');
});
test("mutation timeout never automatically retries",async()=>{
  let calls=0;
  const writer=new WebDavWriteService(new WebDavTransport({...base,timeoutMs:10},async(_url,init)=>{
    calls++;
    await new Promise<void>((_resolve,reject)=>init.signal!.addEventListener("abort",()=>reject(new Error("secret timeout")),{once:true}));
    return new Response(null,{status:201});
  }));
  await assert.rejects(writer.createFile("note.md","note"),fail("OUTCOME_UNCERTAIN"));
  assert.equal(calls,1);
});
test("read failure during preflight is not a mutation uncertainty",async()=>{
  let calls=0;
  const writer=new WebDavWriteService(new WebDavTransport(base,async()=>{calls++;throw new Error("secret");}));
  await assert.rejects(writer.updateFile("note.md","note",'"v1"'),fail("NETWORK_ERROR"));
  assert.equal(calls,1);
});
test("invalid configured file limit fails before access",()=>{
  const transport=new WebDavTransport(base,async()=>{assert.fail("must not fetch");});
  for(const limit of [0,Infinity,4*1024*1024+1]) assert.throws(()=>new WebDavWriteService(transport,{maxFileBytes:limit}),{message:"INVALID_WRITE_LIMIT"});
});

test("missing MOVE source does not send mutation",async t=>{
  const f=await fixture(t);
  await assert.rejects(f.writer.moveFile("missing.md","target.md",'"v1"'),fail("NOT_FOUND",404));
  assert.deepEqual(mutations(f),[]);
});

test("uncertain UPDATE after remote commit never retries",async t=>{
  const f=await fixture(t,{"note.md":mockText("old",'"v1"')},(req,resources,res)=>{
    if(req.method==="PUT"){
      resources.set("note.md",mockText(req.body.toString("utf-8"),'"committed"'));
      res.writeHead(500).end();
      return true;
    }
  });
  await assert.rejects(f.writer.updateFile("note.md","new",'"v1"'),fail("OUTCOME_UNCERTAIN",500));
  assert.deepEqual(mutations(f),["PUT"]);
  assert.equal(content(f.resources.get("note.md")),"new");
});

test("uncertain MOVE after remote commit never retries or attempts rollback",async t=>{
  const f=await fixture(t,{"source.md":mockText("original",'"v1"')},(req,resources,res)=>{
    if(req.method==="MOVE"){
      const item=resources.get("source.md")!;
      resources.set("target.md",item);
      resources.delete("source.md");
      res.writeHead(500).end();
      return true;
    }
  });
  await assert.rejects(f.writer.moveFile("source.md","target.md",'"v1"'),fail("OUTCOME_UNCERTAIN",500));
  assert.deepEqual(mutations(f),["MOVE"]);
  assert.equal(f.resources.has("source.md"),false);
  assert.equal(content(f.resources.get("target.md")),"original");
});
