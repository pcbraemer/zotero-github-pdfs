"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const source = ["../src/github.js","../src/team.js","../src/sync.js","../src/zotero.js",
  "../src/bootstrap.js","fake-github.js"].map(p=>readFileSync(path.join(__dirname,p),"utf8")).join("\n");
const load=Zotero=>new Function("Zotero",source+"\nreturn {Repository,PaperSync,FakeGitHub,collectionIndex,"+
  "subfolder,planMove,GroupFiles,makeTeamKey,openTeam,sealTeam,matchTeam,connectionSettings,gitHash,digest}")(Zotero);
const {Repository,PaperSync,FakeGitHub,collectionIndex,subfolder,planMove,makeTeamKey,openTeam,sealTeam,
  matchTeam,connectionSettings,gitHash,digest}=load({});
const first="AXX45678", second="BYY45678";
const group=12345, folder="Team/Papers";
const pdf=new TextEncoder().encode("%PDF-1.6\nCollection fixture\n%%EOF");
const noop=async()=>{};
const col=(id,name,parentID,key=String(id).padStart(8,"A"))=>({libraryID:7,id,key,name,parentID,synced:true});
function peer(gh=new FakeGitHub(),mirror=true) {
  const local=new Map([[first,pdf]]);
  const cfg={method:"personal",group,repo:gh.repo.full_name,folder,mirror};
  const repo=new Repository(cfg,{access:"test"},{check(){}},noop,gh.request.bind(gh),noop);
  const state={folders:new Map([[first,["Methods/Interviews","Review"]]]),version:1,writable:true};
  const files={
    canUpload:()=>state.writable,
    list:async key=>[...local.keys()].filter(k=>!key||key===k).map(key=>({key})),
    title:()=>"Research paper",
    inspect:async item=>{
      const bytes=local.get(item.key);
      return bytes && {size:bytes.length,hash:await digest("SHA-256",bytes)};
    },
    read:async item=>local.get(item.key),
    async writeNew(item,bytes) {
      assert.equal(local.get(item.key),null);
      local.set(item.key,bytes);
    },
    filing:async()=>({version:state.version,folders:new Map(state.folders),edits:state.edits})
  };
  const engine=new PaperSync(repo,files);
  return {gh,repo,local,cfg,files,state,run:opts=>engine.run(opts)};
}
function writes(gh) {
  return gh.calls.filter(c=>c.method!=="GET");
}
test("a paper in two collections has two direct locations, one nested under its parent",()=>{
  const pick=collectionIndex([col(1,"Education"),col(2,"Learning methods",1),col(3,"Reading list")],7);
  assert.deepEqual(pick([3,2,2]),["Education/Learning methods","Reading list"]);
  assert.deepEqual(pick([1,2]),["Education","Education/Learning methods"]);
  assert.deepEqual(pick([]),[""]);
});
test("duplicate, reserved, decomposed and truncated folder names work across different desktop IDs",()=>{
  const a=[col(1,"History"),col(2,"A/B",1),col(3,"a:b",1),col(4,"A B [AAAAAAA2]",1),
    col(5,".."),col(6,"Con"),col(7,"École".normalize("NFD")),col(8,"Study/Methods"),col(9,"Study/Methods",1),
    col(10,"界".repeat(200)),col(11,"界".repeat(160)+"S")];
  const b=a.map(v=>({...v,id:v.id+30,parentID:v.parentID?v.parentID+30:null})).reverse();
  const pick=collectionIndex(a,7), other=collectionIndex(b,7);
  for (const c of a) assert.deepEqual(pick([c.id]),other([c.id+30]));
  const names=pick(a.map(c=>c.id));
  assert.equal(new Set(names.map(s=>s.toLowerCase())).size,a.length);
  assert.deepEqual(pick([2]),["History/A B [AAAAAAA2]"]);
  assert.deepEqual(pick([5,6,7]),["Untitled collection","_Con","École"].sort());
  assert.deepEqual(pick([8,9]),["History/Study Methods","Study Methods"]);
  assert.ok(names.every(s=>Buffer.byteLength(s)<256));
});
test("deleted parents, invalid links, wrong libraries and unsafe path segments cannot escape the root",()=>{
  const pick=collectionIndex([{...col(1,"Trashed"),deleted:true},col(2,"Nested",1),
    col(3,"Normal"),col(4,"Cycle",5),col(5,"Loop",4),col(6,"Missing",99)],7);
  assert.deepEqual(pick([1,2]),[""]);
  assert.deepEqual(pick([3,2]),["Normal"]);
  for (const id of [4,5,6,99]) assert.throws(()=>pick([id]),/collection hierarchy/);
  assert.throws(()=>collectionIndex([col(1,"Foreign")],10));
  for (const path of [".github/workflows","First//Second","a\\b","x/../y","a/","/x","NUL",
    "a\u0000b","a\u202eb","q/".repeat(65)+"x"]) assert.throws(()=>subfolder(path));
});
test("child attachments use the parent memberships and standalone PDFs use their own",async()=>{
  const parent={libraryID:7,getCollections:()=>[2],synced:true};
  const groupInfo={id:group,libraryType:"group",libraryID:7,libraryVersion:5,waitForDataLoad:noop};
  const {GroupFiles}=load({Groups:{exists:()=>true,get:()=>groupInfo},Items:{get:()=>parent},
    Collections:{getByLibrary:()=>[col(1,"Main"),col(2,"Sub",1),col(3,"Other")]}});
  const files=new GroupFiles({group,mirror:true},new Map());
  const child={key:first,parentID:23,libraryID:7,getCollections(){throw Error("Read the child");}};
  const standalone={key:second,libraryID:7,getCollections:()=>[3]};
  const data=await files.filing([child,standalone]);
  assert.equal(data.version,5);
  assert.deepEqual(data.folders.get(first),["Main/Sub"]);
  assert.deepEqual(data.folders.get(second),["Other"]);
  parent.libraryID=10;
  await assert.rejects(files.filing([child]),/parent/);
});
test("two locations reuse a blob, count one attachment and download only once per desktop",async()=>{
  const a=peer();
  const preview=await a.run({preview:true});
  assert.equal(preview.folderCount,2);
  assert.equal(preview.extraPaths,1);
  assert.deepEqual(preview.exampleFolders,["Methods/Interviews","Review"]);
  assert.equal(writes(a.gh).length,0);
  assert.equal((await a.run()).uploaded,1);
  const gh=a.gh;
  assert.equal(gh.pdfs.length,2);
  assert.equal(new Set(gh.pdfs.map(i=>i.sha)).size,1);
  assert.equal(writes(gh).filter(c=>c.url.endsWith("/blobs")).length,1);
  assert.equal(gh.marker.path,folder+"/.zotero-collections.json");
  assert.equal((await a.repo.snapshot()).records.size,1);
  gh.calls.length=0;
  const b=peer(gh);
  b.state.writable=false;
  b.local.set(first,null);
  assert.equal((await b.run()).downloaded,1);
  assert.deepEqual(b.local.get(first),pdf);
  assert.equal(gh.calls.filter(c=>c.url.endsWith("/blobs/"+gh.pdfs[0].sha)).length,1);
  assert.equal((await b.run()).matched,1);
  assert.equal((await b.run({audit:true})).matched,1);
  assert.equal(writes(gh).length,0);
});
test("add, rename, reparent, remove and unfile preserve the last path and the same PDF",async()=>{
  const {gh,run,state}=peer();
  await run();
  const original=gh.pdfs[0].sha;
  for (const folders of [["A","Methods/Interviews","Review"],["A","Methods/Surveys","Review"],
    ["A","Reports/Methods/Surveys"],["A"],["a"],[""]]) {
    gh.calls.length=0;
    state.version++;
    state.folders.set(first,folders);
    const preview=await run({preview:true});
    assert.equal(preview.refiled,1);
    assert.equal(writes(gh).length,0);
    const result=await run();
    assert.equal(result.refiled,1);
    assert.equal(result.uploaded,0);
    assert.equal(gh.pdfs.length,folders.length);
    assert.ok(gh.pdfs.every(e=>e.sha===original));
    assert.deepEqual(gh.pdfs.map(e=>e.path.split("/").slice(2,-1).join("/")).sort(),folders);
    assert.equal(writes(gh).filter(c=>c.method==="PATCH").length,1);
    assert.ok(!writes(gh).some(c=>c.url.endsWith("/blobs")));
    gh.calls.length=0;
    assert.equal((await run()).refiled,0);
    assert.equal(writes(gh).length,0);
  }
});
test("the entire root moves together including attachments not yet in the local library",async()=>{
  const {gh,cfg,run,repo,local,state}=peer();
  local.set(second,pdf);
  state.folders.set(second,["Topic/History","To read"]);
  await run();
  gh.tree.push({path:"Team/Papers/Topic/History/manual.pdf",type:"blob",mode:"100644"});
  local.delete(second);
  gh.calls.length=0;
  const snapshot=await repo.snapshot();
  cfg.folder="Research/Team";
  const moved=await repo.relocate(snapshot,new Map());
  assert.equal(moved.count,2);
  assert.equal(moved.snapshot.records.get(second).paths.length,2);
  assert.equal(gh.marker.path,"Research/Team/.zotero-collections.json");
  assert.equal(gh.pdfs.filter(e=>e.path.startsWith("Research/Team/")).length,4);
  assert.ok(gh.pdfs.some(e=>e.path==="Team/Papers/Topic/History/manual.pdf"));
  assert.equal(writes(gh).filter(c=>c.method==="PATCH").length,1);
  assert.ok(!writes(gh).some(c=>c.url.endsWith("/blobs")));
  assert.equal((await run()).waiting,1);
});
test("a 0.3.0 repository stays flat until converted, and switching back is lossless",async()=>{
  const {gh,repo,cfg,run,files}=peer(undefined,false);
  await run();
  assert.equal(gh.marker,undefined);
  const original=gh.pdfs[0];
  const flat=await repo.snapshot();
  cfg.mirror=true;
  await assert.rejects(repo.snapshot(),/layout changed/);
  const filing=await files.filing();
  const titles=new Map([[first,"Updated citation"]]);
  const plan=planMove(flat,cfg,titles,filing);
  assert.equal(plan.count,1);
  assert.equal(gh.pdfs.length,1);
  const organized=await repo.relocate(flat,titles,noop,filing);
  assert.equal(organized.count,1);
  assert.ok(gh.pdfs.every(i=>i.sha===original.sha && i.path.endsWith(original.path.split("/").at(-1))));
  const oldClient=peer(gh,false);
  await assert.rejects(oldClient.run(),/layout changed/);
  cfg.mirror=false;
  const restored=await repo.relocate(organized.snapshot,titles);
  assert.equal(restored.count,1);
  assert.equal(gh.marker,undefined);
  assert.deepEqual(gh.pdfs,[original]);
});
test("a newer or equally current collaborator's unsynced filing is not rolled back",async()=>{
  const writer=peer();
  writer.state.version=10;
  await writer.run();
  const peer2=peer(writer.gh);
  peer2.state.folders.set(first,["Stale"]);
  peer2.state.edits=new Set();
  writer.gh.calls.length=0;
  assert.equal((await peer2.run()).stale,true);
  peer2.state.version=10;
  assert.equal((await peer2.run()).refiled,0);
  assert.equal(writes(writer.gh).length,0);
  peer2.state.version=11;
  assert.equal((await peer2.run()).refiled,1);
  assert.equal((await writer.repo.snapshot()).libraryVersion,11);
});
test("read-only, preview, verify and a single open never relocate a PDF",async()=>{
  const {gh,state,run}=peer();
  await run();
  state.folders.set(first,["Other"]);
  state.version++;
  gh.calls.length=0;
  await run({key:first});
  await run({preview:true});
  await run({audit:true});
  state.writable=false;
  await run();
  assert.equal(writes(gh).length,0);
});
test("layout choice is encrypted, persists on reopen, and cannot be changed at the same revision",async()=>{
  const config={method:"team",repo:"test/papers",group,id:42,branch:"main",folder,note:"AJ45L6F8",revision:1,mirror:true};
  const access="github_pat_"+"X".repeat(48),key=makeTeamKey();
  const sealed=await sealTeam(config,access,key);
  assert.match(sealed,/^ZPDF3\./);
  assert.ok(!sealed.includes("mirror") && !sealed.includes(access) && !sealed.includes(folder));
  const result=await openTeam(group,config.note,sealed,key);
  assert.equal(result.config.mirror,true);
  const reopened=connectionSettings(JSON.parse(JSON.stringify(result.config)));
  assert.equal(reopened.mirror,true);
  assert.throws(()=>matchTeam({...reopened,mirror:false},result.config));
  assert.doesNotThrow(()=>matchTeam(reopened,{...result.config,revision:2,mirror:false}));
  await assert.rejects(openTeam(group,config.note,sealed.replace("ZPDF3","ZPDF2"),key));
  await assert.rejects(sealTeam({...config,mirror:"yes"},access,key));
});
test("an original 0.3.0 shared connection keeps its custom folder and single-folder layout",async()=>{
  const key=makeTeamKey(), note="JH8G3F9Z";
  const cipher=require("node:crypto").createCipheriv("aes-256-gcm",Buffer.from(key.slice(6),"base64url"),Buffer.alloc(12,9));
  cipher.setAAD(Buffer.from(["github-pdfs",2,group,note,7].join("|")));
  const payload=JSON.stringify({repo:"test/papers",id:42,branch:"main",folder,access:"github_pat_"+"X".repeat(48)});
  const ciphertext=Buffer.concat([cipher.update(payload),cipher.final(),cipher.getAuthTag()]).toString("base64url");
  const encrypted=["ZPDF2",7,Buffer.alloc(12,9).toString("base64url"),ciphertext].join(".");
  const result=await openTeam(group,note,encrypted,key);
  assert.equal(result.config.folder,folder);
  assert.equal(result.config.mirror,false);
  const {mirror,...legacy}=result.config;
  assert.doesNotThrow(()=>matchTeam(legacy,result.config));
});
test("malformed, duplicated or foreign markers cannot authorize a change to an unrelated folder",async()=>{
  for (const failure of ["duplicate","foreign","untrusted","symlink","oversized","missing"]) {
    const {gh,run}=peer();
    await run();
    const marker=gh.marker;
    if (failure==="duplicate") gh.tree.push({...marker,path:"Other/.zotero-collections.json"});
    if (failure==="foreign") {
      const wrong=new TextEncoder().encode(new TextDecoder().decode(gh.blobs.get(marker.sha)).replace("12345","99999"));
      marker.sha=await gitHash(wrong);
      gh.blobs.set(marker.sha,wrong);
    }
    if (failure==="untrusted") gh.blobs.set(marker.sha,new Uint8Array(marker.size));
    if (failure==="symlink") marker.mode="120000";
    if (failure==="oversized") marker.size=257;
    if (failure==="missing") gh.tree=gh.pdfs;
    gh.calls.length=0;
    await assert.rejects(run(),/marker|multiple folders/);
    assert.equal(writes(gh).length,0);
  }
});
test("the same attachment in two folders must have identical bytes, hash, name and size",async()=>{
  for (const field of ["sha","hash","title","size","root"]) {
    const {gh,run}=peer();
    await run();
    const item=gh.pdfs[1];
    if (field==="sha") item.sha="b".repeat(40);
    if (field==="size") item.size++;
    if (field==="hash") item.path=item.path.replace(/[a-f0-9]{64}/,"c".repeat(64));
    if (field==="title") item.path=item.path.replace("Research paper","Different paper");
    if (field==="root") item.path=item.path.replace(folder,"Unrelated");
    gh.calls.length=0;
    await assert.rejects(run(),/Multiple versions|outside/);
    assert.equal(writes(gh).length,0);
  }
});
test("folder collisions, user files and concurrent commits stop an unsafe reorganization",async()=>{
  for (const failure of ["symlink","conflicting file","case","concurrent","permission"]) {
    const {gh,run,state}=peer();
    await run();
    const original=gh.pdfs.map(i=>i.path);
    state.version++;
    state.folders.set(first,[failure==="case"?"review":"Topic/Other"]);
    if (failure==="symlink") gh.tree.push({path:folder+"/Topic",type:"blob",mode:"120000"});
    if (failure==="conflicting file") gh.tree.push({path:folder+"/Topic",type:"blob",mode:"100644"});
    if (failure==="case") gh.tree.push({path:folder+"/Review/notes.md",type:"blob",mode:"100644"});
    if (failure==="concurrent") gh.race=()=>gh.advance();
    if (failure==="permission") {
      // File editing access expires immediately before the tree write.
      let checks=0;
      Object.defineProperty(state,"writable",{get:()=>++checks<=1});
    }
    await assert.rejects(run());
    assert.deepEqual(gh.pdfs.map(i=>i.path),original);
  }
});
test("an unfiled-only group remembers its layout even when no path needs to move",async()=>{
  const {gh,repo,cfg,run}=peer(undefined,false);
  await run();
  const snapshot=await repo.snapshot();
  cfg.mirror=true;
  const filing={folders:new Map([[first,[""]]]),version:1};
  const switched=await repo.relocate(snapshot,new Map(),noop,filing);
  assert.equal(switched.count,0);
  assert.ok(gh.marker);
  assert.equal(switched.snapshot.mirror,true);
  assert.equal(gh.pdfs.length,1);
  assert.equal(gh.pdfs[0].path,snapshot.records.get(first).path);
});
