"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const source = ["github", "team", "zotero", "bootstrap"].map(name =>
  readFileSync(path.join(__dirname, "../src/" + name + ".js"), "utf8")).join("\n");
function sandbox(Zotero = {}) {
  return new Function("Zotero", source + "\nreturn {makeTeamKey, sealTeam, openTeam, matchTeam, teamMarkup, parseTeamMarkup, tokenPage, personalAuth, connectionSettings, teamRecord, loadTeam, adminGroup, UserError, vault, Connection}")(Zotero);
}
const {makeTeamKey,sealTeam,openTeam,matchTeam,teamMarkup,parseTeamMarkup,tokenPage,
  personalAuth,connectionSettings,UserError} = sandbox();
const conf = {method:"team",repo:"test/papers",group:12345,id:42,branch:"main",note:"AJ45L6F8",revision:1};
const token = "github_pat_" + "X".repeat(48);
const classic = "ghp_" + "a".repeat(36);

test("team mode only accepts a fine-grained token and keeps personal mode separate", () => {
  assert.deepEqual(personalAuth(" "+token+" ",true), {access:token});
  assert.deepEqual(personalAuth(classic,false), {access:classic});
  for (const invalid of ["", "password", "ghu_example", "github_pat_invalid", token+"\nheader", makeTeamKey(),classic]) {
    assert.throws(() => personalAuth(invalid,true),UserError);
  }
});
test("GitHub creation URL pre-fills Contents and owner only, with an expiry", () => {
  for (const readOnly of [true,false]) {
    const url = new URL(tokenPage(conf.repo,readOnly));
    assert.equal(url.origin,"https://github.com");
    assert.equal(url.pathname,"/settings/personal-access-tokens/new");
    assert.equal(url.searchParams.get("target_name"),"test");
    assert.equal(url.searchParams.get("contents"),readOnly ? "read" : "write");
    assert.equal(url.searchParams.get("expires_in"),"30");
    assert.equal(url.searchParams.size,4);
  }
  assert.throws(() => tokenPage("x/owner?admin=true",false),UserError);
});
test("syncable settings expose neither the repository nor the team key nor the GitHub credential", async () => {
  const key = makeTeamKey();
  const sealed = await sealTeam(conf,token,key);
  const markup = teamMarkup(sealed);
  for (const text of [token,key,conf.repo,"github_pat_","zpdf1_"]) assert.equal(markup.includes(text),false);
  assert.equal(parseTeamMarkup(markup),sealed);
  const other = await sealTeam(conf,token,key);
  assert.notEqual(other,sealed);
  const result = await openTeam(conf.group,conf.note,sealed,key);
  assert.equal(result.auth.access,token);
  assert.equal(result.config.id,conf.id);
  const prefs = connectionSettings({...result.config,access:token,teamKey:key,auth:result.auth,secret:token,client:token});
  assert.equal(JSON.stringify(prefs).includes(token),false);
  assert.equal(JSON.stringify(prefs).includes(key),false);
  assert.deepEqual(Object.keys(prefs).sort(),
    ["branch","fingerprint","folder","group","id","method","mirror","note","paused","readOnly","repo","revision"]);
});
test("reject wrong group, note, key, revision, altered ciphertext or format", async () => {
  const key = makeTeamKey();
  const sealed = await sealTeam(conf,token,key);
  const different = index => sealed.slice(0,index) + (sealed[index] === "f" ? "g" : "f") + sealed.slice(index+1);
  for (const args of [
    [conf.group+1,conf.note,sealed,key],[conf.group,"ZZZZZZZZ",sealed,key],
    [conf.group,conf.note,sealed,makeTeamKey()],[conf.group,conf.note,sealed,token],
    ...[sealed.replace(".1.",".2."),different(10),different(31),sealed+".more",sealed.slice(0,-3),
      sealed.replace("ZPDF3","ZPDF1"),"x".repeat(6000)].map(s => [conf.group,conf.note,s,key])
  ]) {
    await assert.rejects(openTeam(...args), error => error instanceof UserError &&
      !error.message.includes(token) && !error.message.includes(key));
  }
});
test("note parser rejects modified HTML, multiple blocks and unrelated content", async () => {
  const sealed = await sealTeam(conf,token,makeTeamKey());
  const html = teamMarkup(sealed);
  assert.equal(parseTeamMarkup(html.replaceAll("</p><p>", "</p>\n<p>")),sealed);
  for (const bad of [html+html,"<p>unrelated</p>"+html,html+"<p>notes</p>",html.replace("Encrypted","Test")]) {
    assert.throws(() => parseTeamMarkup(bad), UserError);
  }
});
test("connection pins the group, note, repository identity and branch across token changes", async () => {
  const key = makeTeamKey();
  const {config} = await openTeam(conf.group,conf.note,await sealTeam(conf,token,key),key);
  for (const change of [{group:22},{note:"JJJJJJJJ"},{repo:"test/other"},{branch:"dev"},{id:121}]) {
    assert.throws(() => matchTeam(config,{...config,revision:4,...change}),UserError);
  }
  matchTeam(config,config);
  matchTeam(config,{...config,revision:3,fingerprint:"f".repeat(64)});
  assert.throws(() => matchTeam(config,{...config,fingerprint:"f".repeat(64)}),UserError);
  assert.throws(() => matchTeam({...config,revision:2},config),UserError);
});
test("duplicate or missing notes fail closed. Group members cannot publish",async () => {
  const group = {libraryID:7,id:conf.group,libraryType:"group",editable:true,isAdmin:false,waitForDataLoad:async()=>{}};
  const items = [];
  const {teamRecord,adminGroup} = sandbox({Groups:{exists:()=>true,get:()=>group},Items:{getAll:async()=>items}});
  assert.throws(() => adminGroup(conf.group),/administrator/);
  group.isAdmin = true;
  assert.equal(adminGroup(conf.group),group);
  group.archived = true;
  assert.throws(() => adminGroup(conf.group),/archived/);
  await assert.rejects(teamRecord(conf.group,true),/archived/);
  group.archived = false;
  assert.equal(await teamRecord(conf.group,true),null);
  await assert.rejects(teamRecord(conf.group), /No shared settings/);
  const note = {libraryID:7,isNote:()=>true,isTopLevelItem:()=>true,hasTag:()=>true};
  items.push(note,note);
  await assert.rejects(teamRecord(conf.group), /Multiple/);
});
test("a rotation in the middle of a job blocks subsequent requests using the old token",async () => {
  const key = makeTeamKey();
  let markup = teamMarkup(await sealTeam(conf,token,key));
  const group = {libraryID:7,id:conf.group,libraryType:"group",waitForDataLoad:async()=>{}};
  const note = {libraryID:7,key:conf.note,isNote:()=>true,isTopLevelItem:()=>true,hasTag:()=>true,
    loadDataType:async()=>{},getNote:()=>markup};
  const {loadTeam} = sandbox({Groups:{exists:()=>true,get:()=>group},
    Items:{getAll:async()=>[note],getByLibraryAndKey:()=>note}});
  const job = {check() {}};
  await loadTeam(conf.group,key,null,job);
  job.check();
  markup = teamMarkup(await sealTeam({...conf,revision:2},token+"Y",key));
  assert.throws(() => job.check(),/changed/);
});
test("existing 0.1.0 app connections retain the saved client ID and branch",() => {
  const app = {group:1,repo:"test/papers",id:2,client:"Iv1234567890abcdefgh",branch:"main",readOnly:false,paused:true};
  assert.deepEqual(connectionSettings(app),app);
});
