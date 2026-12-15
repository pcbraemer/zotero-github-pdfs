"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const source = ["../src/github.js","../src/team.js","../src/sync.js","../src/zotero.js",
  "../src/bootstrap.js","fake-github.js"].map(p => readFileSync(path.join(__dirname,p),"utf8")).join("\n");
const load = new Function("Zotero","Services",source +
  "\nreturn {Connection, FakeGitHub, openTeam, teamMarkup, parseTeamMarkup, vault}");
const token = "github_pat_" + "X".repeat(48);
const personal = {method:"personal",repo:"test/papers",id:42,branch:"main",group:12345,
  folder:"Literature/Papers",mirror:true,paused:true,readOnly:true};

function fixture() {
  const group = {libraryID:7,id:personal.group,libraryType:"group",isAdmin:true,editable:true,
    filesEditable:true,waitForDataLoad:async()=>{}};
  const items = [];
  class Note {
    isNote() { return true; }
    isTopLevelItem() { return true; }
    addTag(tag) { this.tag = tag; }
    hasTag(tag) { return this.tag === tag; }
    async loadPrimaryData() {}
    async loadDataType() {}
    setNote(html) { this.html = html; }
    getNote() { return this.html; }
    async save() { items.push(this); }
  }
  const state = {pref:JSON.stringify(personal),login:{access:token},applied:0};
  const Zotero = {
    Groups:{exists:()=>true,get:()=>group}, Items:{getAll:async()=>items}, Item:Note,
    Utilities:{generateObjectKey:()=>"AJ45L6F8"}, Tags:{getID:()=>false},
    Sync:{Runner:{syncInProgress:false}},
    DB:{async executeTransaction(work) {
      const count = items.length;
      try {
        await work();
        if (state.commitError) throw Error("Database unavailable");
      } catch (e) {
        items.length = count;
        throw e;
      }
    }}
  };
  const Services = {prefs:{getStringPref:()=>state.pref,setStringPref:(_,s)=>{ state.pref = s; }}};
  const api = load(Zotero,Services);
  const github = new api.FakeGitHub();
  const store = {
    async load() { return {...state.login}; },
    async prepareSwitch(current,access,config,secret) {
      assert.equal(current.method,"personal");
      assert.equal(config.method,"team");
      assert.equal(access,token);
      const old = state.login;
      return {
        apply() { state.login = secret; state.applied++; },
        undo() { state.login = old; state.applied--; }
      };
    }
  };
  const c = new api.Connection(store,github.request.bind(github));
  return {c,group,items,github,state,store,api,Zotero,Services};
}

test("sharing reuses the saved PAT, never takes form overrides or transfers a PDF",async () => {
  const {c,items,github,state,api} = fixture();
  await c.preview({mode:"share",group:99999,repo:"other/repo",folder:"elsewhere",mirror:false,
    secret:"github_pat_" + "Y".repeat(48),paused:false,readOnly:false});
  assert.equal(c.result,null);
  assert.equal(c.previewed.selection,null);
  assert.equal(JSON.stringify(c.previewed).includes(token),false);
  assert.equal(c.config.method,"personal");
  assert.equal(items.length,0);
  assert.deepEqual(state.login,{access:token});
  c.discard();
  assert.equal(c.previewed,null);
  assert.equal(items.length,0);
  assert.deepEqual(JSON.parse(state.pref),personal);
  await c.preview({mode:"share"});
  await c.enable();
  const saved = JSON.parse(state.pref);
  for (const [k,v] of Object.entries(personal)) {
    assert.equal(saved[k],k === "method" ? "team" : v);
  }
  assert.equal(c.timer,undefined);
  assert.equal(state.applied,1);
  assert.deepEqual(Object.keys(state.login),["teamKey"]);
  assert.equal(items.length,1);
  const html = items[0].getNote();
  for (const secret of [token,state.login.teamKey]) {
    assert.equal(html.includes(secret) || state.pref.includes(secret),false);
  }
  const opened = await api.openTeam(personal.group,saved.note,api.parseTeamMarkup(html),state.login.teamKey);
  assert.equal(opened.auth.access,token);
  assert.equal(opened.config.folder,personal.folder);
  assert.equal(opened.config.mirror,true);
  assert.ok(github.calls.length > 0 && github.calls.every(req=>req.token===token && req.method==="GET" && !req.raw));
});

test("classic PATs and non-admins are refused before contacting GitHub",async () => {
  for (const [change,error] of [
    [f=>{ f.state.login.access = "ghp_" + "a".repeat(36); },/Replace token/],
    [f=>{ f.group.isAdmin = false; },/administrator/],
    [f=>{ f.group.editable = false; },/administrator/],
    [f=>{ f.group.archived = true; },/archived/],
    [f=>{ f.c.config = null; },/personal token connection/],
    [f=>{ f.c.config.method = "app"; },/personal token connection/]
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(f.c.preview({mode:"share"}),error);
    assert.equal(f.github.calls.length,0);
    assert.equal(f.items.length,0);
    assert.equal(f.state.applied,0);
  }
});

test("an existing or concurrently created settings note is never overwritten",async () => {
  const {c,api,items,state} = fixture();
  await c.preview({mode:"share"});
  const existing = api.teamMarkup(c.previewed.sealed);
  items.push({libraryID:7,isNote:()=>true,isTopLevelItem:()=>true,hasTag:()=>true,
    loadDataType:async()=>{},getNote:()=>existing});
  await assert.rejects(c.enable(),/already exist/);
  c.discard();
  await assert.rejects(c.preview({mode:"share"}),/already has shared settings/);
  assert.equal(items.length,1);
  assert.equal(state.applied,0);
  assert.equal(state.login.access,token);
});

test("sharing rechecks the admin, private repo, identity, branch, config and sync state at save",async () => {
  for (const [change,error] of [
    [f=>{ f.group.isAdmin=false; },/administrator/],
    [f=>{ f.github.repo.private=false; },/private/],
    [f=>{ f.github.repo.id++; },/identity/],
    [f=>{ f.github.repo.default_branch="other"; },/branch/],
    [f=>{ f.state.pref=JSON.stringify({...personal,paused:false}); },/connection changed/],
    [f=>{ f.c.config.folder="different"; },/connection changed/],
    [f=>{ f.c.auth.access="different"; },/connection changed/],
    [f=>{ f.Zotero.Sync.Runner.syncInProgress=true; },/sync to finish/],
    [f=>{ f.store.prepareSwitch=async()=>{ throw Error("locked"); }; },/keychain/],
    [f=>{ f.store.prepareSwitch=async()=>{ f.c.cancel(); }; },/cancelled/]
  ]) {
    const f = fixture();
    await f.c.preview({mode:"share"});
    change(f);
    await assert.rejects(f.c.enable(),error);
    assert.equal(f.items.length,0);
    assert.equal(f.c.config.method,"personal");
    assert.equal(f.state.login.access,token);
    assert.equal(f.state.applied,0);
    assert.ok(f.github.calls.every(req=>req.method==="GET"));
  }
});

test("a failed database commit rolls back both the local login and preferences before retry",async () => {
  const {c,items,state} = fixture();
  await c.preview({mode:"share"});
  state.commitError = true;
  await assert.rejects(c.enable(),/Database unavailable/);
  assert.deepEqual(JSON.parse(state.pref),personal);
  assert.equal(state.applied,0);
  assert.equal(state.login.access,token);
  assert.equal(c.config.method,"personal");
  assert.equal(items.length,0);
  state.commitError = false;
  await c.enable();
  assert.equal(state.applied,1);
  assert.equal(items.length,1);
});

test("a session-only personal sign-in can share without trying to persist the team key",async () => {
  const {c,state,store} = fixture();
  c.sessionOnly = true;
  c.auth = state.login;
  state.login = null;
  store.prepareSwitch = async()=>assert.fail("Unexpected keystore access");
  await c.preview({mode:"share"});
  await c.enable();
  assert.equal(c.config.method,"team");
  assert.equal(c.sessionOnly,true);
  assert.equal(state.login,null);
  assert.match(await c.showTeamKey(),/^zpdf1_/);
  assert.equal(state.pref.includes(c.auth.teamKey),false);
});

test("the login manager refuses a saved token that changed after preview",async () => {
  const {api,Services} = fixture();
  let modified = false;
  Services.logins = {modifyLogin() { modified = true; }};
  api.vault.entry = async()=>({password:"encrypted"});
  api.vault.find = async()=>({password:"old"});
  api.vault.decode = async()=>({access:"different"});
  await assert.rejects(api.vault.prepareSwitch(personal,token,{},{}),/saved token changed/);
  assert.equal(modified,false);
});
