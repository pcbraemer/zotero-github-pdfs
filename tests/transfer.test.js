"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const source = ["../src/github.js","../src/team.js","../src/sync.js","../src/storage.js",
  "../src/zotero.js","../src/bootstrap.js","fake-github.js"].map(p =>
  readFileSync(path.join(__dirname,p),"utf8")).join("\n");
const load = Zotero => new Function("Zotero",source + "\nreturn {storageFolder,remotePath,safeTitle," +
  "repositoryLayout,checkDestination,Repository,GroupFiles,PaperSync,FakeGitHub,GitHubError,digest,makeTeamKey," +
  "sealTeam,openTeam,matchTeam,connectionSettings,zoteroPDF,Connection,teamMarkup,parseTeamMarkup}")(Zotero);
const {storageFolder,remotePath,safeTitle,repositoryLayout,checkDestination,Repository,
  PaperSync,FakeGitHub,digest,makeTeamKey,sealTeam,openTeam,matchTeam,
  connectionSettings,teamMarkup,parseTeamMarkup} = load({});
const group = 12345;
const first = "GHA4678L", second = "HKK23456";
const folder = "Seminar 1/Économie & Recht";
const hash = "b".repeat(64);
const bytes = new TextEncoder().encode("%PDF-1.6\nTest file\n%%EOF");
const noop = async () => {};
const freshJob = () => ({check(){ if (this.cancelled) throw new Error("cancel"); }});
function client(gh,dir,job = freshJob()) {
  return new Repository({repo:gh.repo.full_name,group,folder:dir},{access:"test"},job,noop,
    gh.request.bind(gh),noop);
}
test("custom folder is exact and rejects paths that can escape or target reserved names",() => {
  assert.equal(storageFolder(group), "zotero-pdfs/v1/12345");
  assert.equal(storageFolder(group,folder.normalize("NFD")),folder);
  assert.equal(remotePath(group,first,hash,"Study A",folder),
    folder + "/Study A - Z12345-" + first + "-" + hash + ".pdf");
  for (const dir of ["/abs", "./foo", "a//b", "b/", ".GiTHub/workflows", "a/.git", "a/..", "a/../b",
    "a\\b", "LPT1", "x:foo"," x", "x.", "a\u0000b", "a\nb","a\u202eb","q".repeat(201),
    "zotero-pdfs/v1/123", "http://host/x", null, []]) {
    assert.throws(() => storageFolder(group,dir));
  }
});
test("paper names retain Unicode within a portable byte limit and cannot create extra folders",() => {
  assert.equal(safeTitle("...Übung: A/B \\ C? – 資料"),"Übung A B C – 資料");
  assert.equal(safeTitle("   ..."),"Untitled attachment");
  assert.equal(safeTitle("CON"),"_CON");
  const title = "∇📄".repeat(300);
  const name = remotePath(group,first,hash,title,folder).split("/").at(-1);
  assert.ok(Buffer.byteLength(name) < 255);
  assert.ok(name.startsWith("∇📄"));
  assert.equal(safeTitle(safeTitle(title)),safeTitle(title));
  assert.notEqual(remotePath(group,first,hash,title,folder),remotePath(group,second,hash,title,folder));
});
test("titles come from the parent, with a filename fallback for standalone PDFs",() => {
  const {GroupFiles} = load({Items:{get:()=>({libraryID:4,isRegularItem:()=>true,
    getField:()=> "A <i>study</i> &amp; a <sup>test</sup>"})}});
  const title = item => GroupFiles.prototype.title.call({libraryID:4},item);
  const pdf = {getField:()=>"PDF",attachmentFilename:"Jürgen – Daten.pdf"};
  assert.equal(title({...pdf,parentID:6}),"A study & a test");
  assert.equal(title(pdf),"Jürgen – Daten");
  assert.equal(title({...pdf,getField:()=>"Preprint"}),"Preprint");
});
test("folder detection rejects prefix collisions, symlinks, split layouts and other groups",async () => {
  for (const entry of [{path:"Papers",type:"blob",mode:"120000"},{path:"Papers",type:"commit"},
    {path:"Papers",type:"blob"},{path:"papers",type:"tree"}]) {
    const snapshot = repositoryLayout({truncated:false,tree:[entry]},group);
    assert.throws(()=>checkDestination(snapshot,"Papers/2026"),/conflicts/);
  }
  const gh = new FakeGitHub();
  await gh.seed(group,first,bytes,folder,"First");
  await gh.seed(group,second,bytes,"another","Second");
  await assert.rejects(client(gh,folder).snapshot({discover:true}),/multiple folders/);
  gh.tree.pop();
  await assert.rejects(client(gh,"elsewhere").snapshot(),/moved/);
  gh.tree[0].path = gh.tree[0].path.replace("Z12345","Z88221");
  await assert.rejects(client(gh,folder).snapshot(),/another group/);
  assert.ok(gh.calls.every(c=>c.method==="GET"));
});
test("0.2.0 key-only names are upgraded in place without reuploading or rewriting on each sync", async () => {
  const gh = new FakeGitHub();
  await gh.seed(group,first,bytes);
  const record=gh.tree[0], sha = record.sha;
  record.path = storageFolder(group)+"/"+first+"-"+await digest("SHA-256",bytes)+".pdf";
  const repo = client(gh);
  let title = "Paper One", writable = false;
  const sync = new PaperSync(repo,{list:async()=>[{key:first}],title:()=>title,
    canUpload:()=>writable,inspect:async()=>({hash:await digest("SHA-256",bytes),size:bytes.length})});
  assert.equal((await sync.run()).renamed,0);
  writable = true;
  assert.equal((await sync.run({preview:true})).renamed,1);
  assert.ok(gh.calls.every(c=>c.method==="GET"));
  assert.equal((await sync.run()).renamed,1);
  title = "Local unsynced edit";
  assert.equal((await sync.run()).renamed,0);
  assert.equal(gh.tree.length,1);
  assert.ok(gh.tree[0].path.includes("/Paper One - Z12345-"));
  assert.equal(gh.tree[0].sha,sha);
  assert.equal(gh.calls.filter(c=>c.method==="PATCH").length,1);
  assert.equal(gh.calls.filter(c=>c.method==="POST" && c.url.endsWith("/blobs")).length,0);
});
test("move changes only the managed paths and reuses the exact SHA in one commit", async () => {
  const gh = new FakeGitHub();
  const sources = [first,second];
  for (const key of sources) await gh.seed(group,key,bytes,folder,"Same title");
  const originals = gh.tree.map(o=>o.sha);
  const untouched = [{path:folder+"/readme.txt",type:"blob"}, {path:"new/folder/manual.pdf",type:"blob"}];
  gh.tree.push(...untouched);
  const repo = client(gh,"new/folder");
  const snapshot = await repo.snapshot({discover:true});
  assert.equal(snapshot.activeFolder,folder);
  const moved = await repo.relocate(snapshot,new Map());
  assert.equal(moved.count,2);
  assert.deepEqual(gh.tree.slice(0,2),untouched);
  assert.deepEqual(gh.tree.slice(2).map(o=>o.sha),originals);
  assert.ok(gh.tree.slice(2).every(e=>e.path.startsWith("new/folder/Same title - ")));
  assert.equal(gh.commits.size,1);
  assert.equal((await repo.relocate(moved.snapshot,new Map())).count,0);
});
test("a concurrent writer or a permission loss aborts moves and keeps the original branch",async () => {
  for (const change of ["race","access","cancel"]) {
    const gh = new FakeGitHub();
    await gh.seed(group,first,bytes,folder,"Title");
    const path = gh.tree[0].path;
    const repo = client(gh,"Destination");
    const original = await repo.snapshot({discover:true});
    if (change === "race") gh.race = () => gh.advance();
    if (change === "access") gh.repo.permissions.push=false;
    if (change === "cancel") repo.job.cancelled=true;
    await assert.rejects(repo.relocate(original,new Map()));
    assert.equal(gh.tree[0].path,path);
  }
});
test("a folder move cannot overwrite an existing target",async () => {
  const gh = new FakeGitHub();
  await gh.seed(group,first,bytes,folder,"Title");
  const repo = client(gh,"Other");
  gh.tree.push({path:"Other/"+gh.tree[0].path.split("/").at(-1),type:"tree"});
  const snapshot = await repo.snapshot({discover:true});
  await assert.rejects(repo.relocate(snapshot,new Map()), /overwriting/);
  assert.ok(gh.calls.every(c=>c.method==="GET"));
});
test("shared folder stays encrypted, survives restart and needs a new revision",async () => {
  const conf = {method:"team",repo:"test/papers",group,id:42,branch:"main",note:"AJ45L6F8",revision:1,folder};
  const token = "github_pat_" + "X".repeat(48), key = makeTeamKey();
  const sealed = await sealTeam(conf,token,key);
  const note = teamMarkup(sealed);
  assert.ok(!note.includes(folder) && !note.includes(token) && !note.includes(key));
  const {config} = await openTeam(group,conf.note,parseTeamMarkup(note),key);
  assert.equal(connectionSettings(JSON.parse(JSON.stringify(config))).folder,folder);
  assert.throws(()=>matchTeam({...config,folder:"wrong"},config));
  matchTeam({...config,folder:"old"}, {...config,revision:2});
  await assert.rejects(sealTeam({...conf,folder:"a/../b"},token,key));
  await assert.rejects(openTeam(group,conf.note,sealed.replace("ZPDF3","ZPDF1"),key));
});
test("an original 0.2.0 settings note still unlocks with its original key and folder",async () => {
  const key = makeTeamKey(), note = "ABCDEFGH", revision = 3;
  const raw = Buffer.from(key.slice(6),"base64url");
  const cipher = require("node:crypto").createCipheriv("aes-256-gcm",raw,Buffer.alloc(12,1));
  cipher.setAAD(Buffer.from(["github-pdfs",1,group,note,revision].join("|")));
  const payload = JSON.stringify({repo:"test/papers",id:42,branch:"main",access:"github_pat_"+"X".repeat(48)});
  const ciphertext = Buffer.concat([cipher.update(payload),cipher.final(),cipher.getAuthTag()]).toString("base64url");
  const encrypted = ["ZPDF1",revision,Buffer.alloc(12,1).toString("base64url"),ciphertext].join(".");
  const result = await openTeam(group,note,parseTeamMarkup(teamMarkup(encrypted)),key);
  assert.equal(result.config.folder,"zotero-pdfs/v1/12345");
  assert.equal(result.config.revision,3);
});

function storageFixture({status=302,location="https://files.zotero.net/sample",server="https://api.zotero.org",
  md5="a".repeat(32),missing=[]} = {}) {
  const uri = server+"/groups/"+group+"/items/"+first+"/file";
  const requests = [];
  const {zoteroPDF} = load({
    getMainWindow:()=>({AbortController}),
    Sync:{Data:{Local:{getAPIKey:async()=>"test-api-key"}},Runner:{
      getAPIClient:({apiKey})=>({
        buildRequestURI:({libraryType,libraryTypeID,target})=>server+"/"+libraryType+"s/"+libraryTypeID+"/"+target,
        getHeaders:()=>({"Zotero-API-Key":apiKey})
      })
    }},
    HTTP:{request:async(method,url,options)=>{
      requests.push({method,url,options});
      return {status,getResponseHeader(name){
        const headers = {Location:location,"Zotero-File-MD5":md5,"Zotero-File-Modification-Time":"1770000000000",
          "Zotero-File-Compressed":"No"};
        if (!(name in headers) || missing.includes(name)) throw new Error("Missing header");
        return headers[name];
      }};
    }}
  });
  return {requests,uri,download:(job=freshJob())=>zoteroPDF(group,{key:first},job)};
}
test("a Zotero Storage redirect carries no credentials to the signed file host",async t=>{
  const seen=[];
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    seen.push({url,options});
    return new Response(bytes);
  });
  for (const location of ["https://files.zotero.net/fixture?temporary=example",
    "https://zoterofilestorage.s3.us-east-1.amazonaws.com/x",
    "https://s3.amazonaws.com/zoterofilestorage/x"]) {
    const file=storageFixture({location});
    const result=await file.download();
    assert.deepEqual(result.bytes,bytes);
    assert.equal(result.mtime,1770000000000);
    assert.equal(file.requests.length,1);
    const call=file.requests[0];
    assert.equal(call.url,file.uri);
    assert.equal(call.method,"GET");
    assert.equal(call.options.followRedirects,false);
    assert.equal(call.options.noCache,true);
    assert.equal(call.options.headers["Zotero-API-Key"],"test-api-key");
    const {url,options}=seen.at(-1);
    assert.equal(url,location);
    assert.equal(options.headers,undefined);
    assert.equal(options.credentials,"omit");
    assert.equal(options.redirect,"error");
    assert.equal(options.referrerPolicy,"no-referrer");
    assert.equal(options.method,"GET");
  }
  assert.equal(seen.length,3);
});
test("missing records, incomplete metadata and unexpected cloud URLs are blocked before download",async t=>{
  const fetch = t.mock.method(globalThis,"fetch",async()=>new Response(bytes));
  for (const location of ["http://files.zotero.net/doc","https://files.zotero.net.example.com/doc",
    "https://attacker@files.zotero.net/doc","https://s3.amazonaws.com/otherbucket/doc",
    "https://files.zotero.net:5555/doc","https://github.com/download"]) {
    await assert.rejects(storageFixture({location}).download(),/Unexpected Zotero Storage/);
  }
  await assert.rejects(storageFixture({status:404}).download(),/Missing locally/);
  await assert.rejects(storageFixture({md5:"?"}).download(),/incomplete/);
  await assert.rejects(storageFixture({missing:["Zotero-File-MD5"]}).download(),/incomplete/);
  await assert.rejects(storageFixture({missing:["Location"]}).download(),/download URL/);
  const mismatch=storageFixture({server:"https://other.invalid"});
  await assert.rejects(mismatch.download(),/standard Zotero/);
  assert.equal(mismatch.requests.length,0);
  assert.equal(fetch.mock.callCount(),0);
});
test("invalid, oversized or cancelled cloud data cannot reach the local writer",async t=>{
  const file=storageFixture();
  const responses=[new Response("invalid"),new Response(bytes,{headers:{"Content-Length":60*1024*1024}}),
    new Response(null,{status:403})];
  const job=freshJob();
  t.mock.method(globalThis,"fetch",async()=>{
    if (responses.length) return responses.shift();
    job.cancelled=true;
    return new Response(bytes);
  });
  await assert.rejects(file.download(),/invalid/);
  await assert.rejects(file.download(),/size limit/);
  await assert.rejects(file.download(),/download failed/);
  await assert.rejects(file.download(job),/cancel/);
  assert.equal(job.controller,null);
});
test("preview, verification, opening a single paper and a read-only sync cannot publish migrated files",async()=>{
  for (const options of [{preview:true},{audit:true},{key:first},{readOnly:true},{noPush:true}]) {
    const gh=new FakeGitHub();
    gh.repo.permissions.push=!options.noPush;
    let retrievals=0;
    const sync = new PaperSync(client(gh,folder),{list:async()=>[{key:first}],title:()=>"Study",
      canUpload:()=>!options.readOnly,inspect:async()=>null,canRetrieve:()=>true,
      retrieve:async()=>{ retrievals++; return {hash,size:bytes.length}; }});
    const result = await sync.run(options);
    assert.equal(result.fromZotero,1);
    assert.equal(retrievals,options.preview || options.audit ? 0 : 1);
    assert.equal(result.recovered,retrievals);
    assert.equal(result.issues.length,options.readOnly || options.noPush ? 1 : 0);
    assert.ok(gh.calls.every(c=>c.method==="GET"));
  }
});
test("a damaged GitHub readback is never reported as a verified transfer",async()=>{
  const gh=new FakeGitHub(), repo=client(gh,folder);
  const send=repo.request;
  repo.request=async(url,args)=>args.raw ? new Uint8Array(bytes.length) : send(url,args);
  const sync=new PaperSync(repo,{list:async()=>[{key:first}],title:()=>"Paper",
    canUpload:()=>true,inspect:async()=>null,canRetrieve:()=>true,
    retrieve:async()=>({hash:await digest("SHA-256",bytes),size:bytes.length}),read:async()=>bytes});
  const result=await sync.run();
  assert.equal(result.recovered,1);
  assert.equal(result.uploaded,1);
  assert.equal(result.verified,0);
  assert.match(result.issues[0],/integrity check/);
});
test("a legacy attachment in conflict retains its original path and contents",async()=>{
  const gh=new FakeGitHub();
  await gh.seed(group,first,bytes);
  const path=storageFolder(group)+"/"+first+"-"+await digest("SHA-256",bytes)+".pdf";
  gh.tree[0].path=path;
  const sync=new PaperSync(client(gh),{list:async()=>[{key:first}],title:()=>"Changed locally",
    canUpload:()=>true,inspect:async()=>({hash,size:bytes.length})});
  const result=await sync.run();
  assert.equal(result.renamed,0);
  assert.match(result.issues[0],/Different contents/);
  assert.equal(gh.tree[0].path,path);
  assert.ok(gh.calls.every(c=>c.method==="GET"));
});
