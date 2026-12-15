"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const source = ["../src/github.js","../src/storage.js","../src/zotero.js","../src/replacement.js",
  "fake-github.js"].map(p=>readFileSync(path.join(__dirname,p),"utf8")).join("\n");
const load = new Function("Zotero","IOUtils","PathUtils",source+
  "\nreturn {ReplacementReview,Repository,FakeGitHub,UserError,digest,verifyGroupVersion,cloudCopy};");
const md5 = "1".repeat(32);
const bytes = new TextEncoder().encode("%PDF-1.6\nTest file\n%%EOF");

async function fixture() {
  const group = {id:12345,libraryID:4,libraryVersion:17,filesEditable:true};
  const parent = {libraryID:4,key:"J81Y22LA",synced:true,version:6,isInTrash:()=>false,hasChanged:()=>false,
    isRegularItem:()=>true,getField:()=>"The <i>history</i> of learning &amp; teaching"};
  const item = {id:5,key:"C34Q82DK",libraryID:4,parentID:3,attachmentFilename:"paper.pdf",
    attachmentPath:"storage:paper.pdf",attachmentLinkMode:0,version:7,synced:true,attachmentSyncedHash:md5,
    attachmentSyncState:2,isEditable:()=>true,hasChanged:()=>false,hasNote:async()=>false,
    getAnnotations:()=>[],getRelations:()=>({}),getField:()=>"PDF",hasEmbeddedAnnotations:async()=>false};
  const state = {version:17,cloud:302,md5,compressed:"No",references:[],extra:[],requests:[],writes:[]};
  const base = "https://api.zotero.org/groups/12345/items";
  const Zotero = {
    Items:{get:()=>parent,getByLibraryAndKey:(id,key)=>id===4 && key===item.key && item},
    DB:{columnQueryAsync:async(sql,params)=>{
      assert.deepEqual(params,[4,4,4]);
      assert.match(sql,/itemNotes.*itemAnnotations.*itemRelations/);
      return state.references;
    }},
    Reader:{_readers:[]},
    Utilities:{generateObjectKey:()=>"C37K22WB",Internal:{md5Async:async()=>md5}},
    Sync:{Storage:{Local:{SYNC_STATE_IN_CONFLICT:5}},
      Data:{Local:{getAPIKey:async()=>"local-only",hasObjectsInSyncQueue:async()=>!!state.queue}},
      Runner:{getAPIClient:()=>({
        getHeaders:()=>({"Zotero-API-Key":"local-only"}),
        buildRequestURI:params=>(state.server || "https://api.zotero.org")+"/groups/"+params.libraryTypeID+"/"+
          params.target+(params.format ? "?format=versions&since="+params.since : "")
      })}},
    HTTP:{request:async(method,url,options)=>{
      state.requests.push(url);
      assert.equal(method,"GET");
      assert.equal(options.followRedirects,false);
      assert.equal(options.headers["Zotero-API-Key"],"local-only");
      assert.ok(url.startsWith(base));
      if (url.includes("?")) return {status:200,getResponseHeader:()=>String(state.version)};
      assert.equal(url,base+"/"+item.key+"/file");
      return {status:state.cloud,getResponseHeader:name=>({"Zotero-File-MD5":state.md5,
        "Zotero-File-Compressed":state.compressed})[name]};
    }}
  };
  const path = "/data/"+item.key+"/paper.pdf";
  const IOUtils = {getChildren:async dir=>[path,...[".zotero-ft-cache",".zotero-reader-state",...state.extra].map(f=>dir+"/"+f)]};
  const {ReplacementReview,Repository,FakeGitHub,digest,UserError} = load(Zotero,IOUtils,{parent:require("node:path").dirname,
    filename:require("node:path").basename});
  const gh = new FakeGitHub();
  await gh.seed(group.id,item.key,bytes,undefined,"Example");
  const config = {group:group.id,repo:gh.repo.full_name,mirror:false};
  const job = {check(){ if (this.cancelled) throw new UserError("Cancelled"); }};
  const files = {config,libraryID:4,group:()=>group,list:async()=>[item],canUpload:()=>group.filesEditable && !config.readOnly,
    inspect:async()=>state.missing ? null : {size:bytes.length,hash:state.hash || await digest("SHA-256",bytes)},path:()=>path};
  const repo = new Repository(config,{access:"private"},job,null,gh.request.bind(gh),async()=>{});
  const reviewer = new ReplacementReview(files,job,()=>{},repo);
  // Only integration tests are allowed to exercise a real item transaction.
  reviewer.replaceOne = async row=>state.writes.push(row.key);
  const local = new ReplacementReview(files,job,()=>{});
  return {reviewer,local,repo,files,job,gh,state,group,parent,item,Zotero};
}

test("a local review returns complete citation titles and never contacts either service", async()=>{
  const {local,gh,state,parent}=await fixture();
  parent.getField=()=>"X".repeat(210)+" <i>Methods</i> &amp; Data";
  const {rows}=await local.review();
  assert.equal(rows[0].state,"local");
  assert.equal(rows[0].title,"X".repeat(210)+" Methods & Data");
  assert.equal(gh.calls.length+state.requests.length,0);
  await assert.rejects(local.replace({local:true,rows},[rows[0].key]),/connected group/);
});

test("annotations including trashed ones, notes and related items give specific reasons",async()=>{
  const {item,local,state}=await fixture();
  item.getAnnotations=(includeTrashed,ids)=>includeTrashed && ids ? [1,2] : [];
  item.hasEmbeddedAnnotations=async()=>true;
  item.hasNote=async()=>true;
  item.getRelations=()=>({"dc:relation":["another item"]});
  state.references=["zotero://open-pdf/groups/12345/items/"+item.key.toLowerCase()+"?page=2"];
  const {rows:[row]}=await local.review();
  assert.equal(row.state,"blocked");
  assert.equal(row.title,"The history of learning & teaching");
  assert.match(row.reasons.join(" "),/2 Zotero annotations.*has a note.*related items.*references.*embedded/);
});

for (const [label,change,reason] of [
  ["PDF worker failure",({item})=>item.hasEmbeddedAnnotations=async()=>{throw Error("private filename");},/Could not check/],
  ["unavailable PDF worker",({item})=>item.hasEmbeddedAnnotations=async()=>undefined,/Could not check/],
  ["unknown sidecar file",({state})=>state.extra=["research notes.txt"],/additional files/],
  ["open PDF",({Zotero,item})=>Zotero.Reader._readers.push({itemID:item.id}),/Close this PDF/],
  ["no parent",({item})=>item.parentID=false,/standalone/],
  ["missing PDF",({state})=>state.missing=true,/unavailable on this computer/],
  ["old metadata",({parent})=>parent.synced=false,/Sync the paper/],
  ["uncommitted attachment",({item})=>item.hasChanged=()=>true,/Sync the paper/],
  ["file conflict",({item})=>item.attachmentSyncState=5,/file conflict/],
  ["download-only",({files})=>files.config.readOnly=true,/disabled/],
  ["Zotero editing revoked",({item})=>item.isEditable=()=>false,/disabled/],
  ["GitHub read-only",({gh})=>gh.repo.permissions.push=false,/write access/],
  ["no GitHub copy",({gh})=>gh.tree=[],/No GitHub copy/],
  ["bad local checksum",({state})=>state.hash="a".repeat(64),/differs/],
  ["damaged remote blob",({gh})=>gh.blobs.set(gh.pdfs[0].sha,bytes.slice(0,-1)),/integrity/],
  ["cloud checksum mismatch",({state})=>state.md5="f".repeat(32),/checksum/],
  ["missing cloud metadata",({state})=>state.md5=null,/checksum/],
  ["missing cloud copy with cached hash",({state})=>state.cloud=404,/disagree/],
  ["unexpected cloud response",({state})=>state.cloud=200,/Cannot verify/],
  ["compressed file",({state})=>state.compressed="Yes",/ZIP/],
  ["pending sync error",({state})=>state.queue=true,/sync errors/],
  ["teammate edited group",({state})=>state.version=18,/group changed/],
  ["Zotero syncing",({Zotero})=>Zotero.Sync.Runner.syncInProgress=true,/Finish Zotero/],
  ["custom server",({state})=>state.server="https://example.com",/standard Zotero/]
]) test("refuse "+label+" and reject a forced selection",async()=>{
  const ctx=await fixture();
  change(ctx);
  const result=await ctx.reviewer.review();
  const [row]=result.rows;
  assert.equal(row.state,"blocked");
  assert.match(row.reasons.join(" "),reason);
  assert.doesNotMatch(row.reasons.join(" "),/private filename/);
  await assert.rejects(ctx.reviewer.replace(result,[row.key]),/only the reviewed/);
  assert.equal(ctx.state.writes.length,0);
  assert.ok(ctx.gh.calls.every(c=>c.method==="GET" && c.token==="private"));
  if (label==="custom server") assert.equal(ctx.state.requests.length,0);
});

test("skip an attachment without a Zotero cloud copy, even with no local sync hash",async()=>{
  const {state,item,reviewer,gh}=await fixture();
  state.cloud=404;
  item.attachmentSyncedHash=null;
  const report=await reviewer.review();
  assert.equal(report.rows[0].state,"skip");
  await assert.rejects(reviewer.replace(report,[item.key]),/only the reviewed/);
  assert.ok(gh.calls.every(c=>c.method==="GET"));
});

test("approval is scoped to the group, exact selection, reviewed records and one attempt",async()=>{
  const {reviewer,item,gh,state}=await fixture();
  const report=await reviewer.review();
  assert.equal(report.rows[0].state,"ready");
  await assert.rejects(reviewer.replace({...report,group:12346},[item.key]),/connected group/);
  for (const keys of [[],[item.key,item.key],["OTHERKEY"]]) {
    await assert.rejects(reviewer.replace(report,keys),/only the reviewed/);
  }
  assert.ok(gh.calls.every(c=>c.method==="GET"));
  await reviewer.replace(report,[item.key]);
  assert.deepEqual(state.writes,[item.key]);
  assert.equal(report.rows[0].state,"done");
  assert.equal(gh.pdfs.length,2);
  assert.equal(gh.pdfs[0].sha,gh.pdfs[1].sha);
  assert.ok(!gh.calls.some(c=>c.method==="POST" && c.url.endsWith("/blobs")));
  await assert.rejects(reviewer.replace(report,[item.key]),/connected group/);
  assert.equal(state.writes.length,1);
});

for (const [label,change] of [
  ["a new highlight",({item})=>item.getAnnotations=()=>[5]],
  ["a new attachment link",({state,item})=>state.references=[item.key]],
  ["a conflicting version",({item})=>item.version++],
  ["a new title",({parent})=>parent.getField=()=>"Another paper"],
  ["a different parent",({item})=>item.parentID++],
  ["a missing source",({files})=>files.list=async()=>[]],
  ["a data sync",({group,state})=>state.version=++group.libraryVersion],
  ["a newly damaged PDF",({gh})=>gh.blobs.set(gh.pdfs[0].sha,new Uint8Array())]
]) test("recheck before any GitHub write catches "+label,async()=>{
  const context=await fixture();
  const {reviewer,item,gh,state}=context;
  const report=await reviewer.review();
  change(context);
  await reviewer.replace(report,[item.key]);
  assert.equal(report.rows[0].state,"blocked");
  assert.equal(state.writes.length,0);
  assert.ok(gh.calls.every(c=>c.method==="GET"));
});

test("a concurrent branch update preserves the original and prevents the local transaction",async()=>{
  const {reviewer,item,gh,state}=await fixture();
  const report=await reviewer.review();
  gh.race=()=>gh.advance();
  await reviewer.replace(report,[item.key]);
  assert.equal(report.rows[0].state,"blocked");
  assert.equal(state.writes.length,0);
  assert.equal(gh.pdfs.length,1);
  assert.ok(gh.calls.every(c=>!c.data?.force));
});

test("bad readback after publishing never reaches the Zotero transaction",async()=>{
  const {reviewer,item,gh,state}=await fixture();
  const report=await reviewer.review();
  gh.race=()=>gh.blobs.set(gh.pdfs[0].sha,bytes.slice(0,-1));
  await reviewer.replace(report,[item.key]);
  assert.equal(report.rows[0].state,"blocked");
  assert.match(report.rows[0].reasons.join(" "),/integrity/);
  assert.equal(state.writes.length,0);
  assert.equal(gh.pdfs.length,2);
});

test("stopping midway never writes an unverified attachment",async()=>{
  const {reviewer,item,gh,state,job}=await fixture();
  const report=await reviewer.review();
  gh.race=()=>{job.cancelled=true;};
  await assert.rejects(reviewer.replace(report,[item.key]),/Cancelled/);
  assert.equal(state.writes.length,0);
  assert.ok(gh.pdfs.some(file=>file.path.includes(item.key)));
});
