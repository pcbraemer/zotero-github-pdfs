"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {createHash} = require("node:crypto");
const source = ["../src/github.js", "../src/sync.js", "fake-github.js"].map(p =>
  readFileSync(path.join(__dirname, p), "utf8")).join("\n");
const {Repository, PaperSync, FakeGitHub, digest, validPDF, gitHash, signIn, validateSetup,
  toBase64, GitHubError, indexTree, send, API, TOKEN, DEVICE, MAX_PDF, UserError} =
  new Function("Zotero", source + "\nreturn {Repository, PaperSync, FakeGitHub, digest, validPDF, gitHash, signIn, validateSetup, toBase64, GitHubError, indexTree, send, API, TOKEN, DEVICE, MAX_PDF, UserError}")(
    {getMainWindow: () => ({AbortController})});
const setup = {group: 45678, repo: "test/papers", client: "Iv1234567890abcdefgh"};
const now = async () => {};
const freshJob = () => ({check() { if (this.cancelled) throw new UserError("Cancelled"); }});
const sample = text => new TextEncoder().encode("%PDF-1.6\n" + text + "\n%%EOF");
const key1 = "ABCDEFGH", key2 = "ABCDEFGJ", key3 = "ABCDEFGK";
const pdf = sample("hello");
function fixture(gh = new FakeGitHub(), files = {}) {
  const local = new Map(Object.entries(files));
  const adapter = {
    canUpload: () => true,
    list: async key => [...local.keys()].filter(k => !key || k === key).map(key => ({key})),
    inspect: async ({key}) => {
      const b = local.get(key);
      return b && {hash: await digest("SHA-256", b), size: b.length};
    },
    read: async ({key}) => local.get(key),
    writeNew: async ({key}, bytes) => {
      assert.equal(local.get(key), null);
      local.set(key, bytes);
    }
  };
  const repo = new Repository({...setup}, {access: "ghu_example"}, freshJob(), now, gh.request.bind(gh), now);
  const engine = new PaperSync(repo, adapter);
  return {engine, repo, local, gh, adapter, run: opts => engine.run(opts)};
}
test("setup rejects URLs, personal tokens, paths, and invalid groups", () => {
  assert.deepEqual(validateSetup(setup), setup);
  for (const repo of ["../evil", "a/..", "foo/.","a/b%20", "a/b/c", "https://github.com/x/y", "a/b?x", "a/b#x"]) {
    assert.throws(() => validateSetup({...setup, repo}));
  }
  assert.throws(() => validateSetup({...setup, group: 0}));
  assert.throws(() => validateSetup({...setup, client: "github_pat_invalid"}));
});
test("binary-safe Base64 and Git object IDs agree with independent Node implementation", async () => {
  for (const size of [0, 1, 24575, 24576, 24577, 1024 * 1024 + 73]) {
    const b = Buffer.alloc(size, 0x9e);
    assert.equal(toBase64(b), b.toString("base64"));
    assert.equal(await gitHash(b), createHash("sha1").update("blob " + size + "\0").update(b).digest("hex"));
  }
  assert.equal(validPDF(pdf), true);
  assert.equal(validPDF(pdf.slice(0,-5)), false);
  assert.equal(validPDF(new Uint8Array(MAX_PDF+1)), false);
});
test("device flow handles authorization_pending, slow_down, expiry, cancellation and denial", async () => {
  const gh = new FakeGitHub();
  gh.grants.unshift({error: "authorization_pending"}, {error: "slow_down"});
  const delays = [];
  let code;
  const auth = await signIn(setup.client, c => code = c, freshJob(), gh.request.bind(gh), async d => delays.push(d));
  assert.equal(code, "ABCD-1234");
  assert.deepEqual(delays, [5000,5000,10000]);
  assert.equal(auth.access, "ghu_example");
  assert.ok(auth.expires > Date.now());
  await assert.rejects(signIn(setup.client, now, freshJob(), gh.request.bind(gh), now), /expired/);
  gh.grants.push({error:"access_denied"});
  await assert.rejects(signIn(setup.client, now, freshJob(), gh.request.bind(gh), now), /declined/);
  const job = freshJob();
  await assert.rejects(signIn(setup.client, () => {job.cancelled = true;}, job, gh.request.bind(gh), now), /Cancelled/);
});
test("refresh rotates before expiration and never sends client secrets", async () => {
  const {repo,gh} = fixture();
  repo.auth = {access:"old", refresh:"old-refresh", expires:1};
  let saved;
  repo.save = auth => {saved = auth;};
  await repo.snapshot();
  assert.equal(gh.calls[0].url, TOKEN);
  assert.deepEqual(gh.calls[0].data, {grant_type:"refresh_token",client_id:setup.client,refresh_token:"old-refresh"});
  assert.equal(gh.calls[1].token, saved.access);
  assert.equal(saved.refresh, "ghr_example");
});
test("HTTP transport rejects foreign origins, avoids credentials and redacts errors", async t => {
  await assert.rejects(send("https://example.com/", {token:"private"}), /origin/);
  await assert.rejects(send(API + "/user"), /sign-in/);
  const job = freshJob();
  let options;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    options = init;
    return {ok:false, status:429, headers:new Headers({"Retry-After":"120"}), json: async () => ({message:"private data"})};
  });
  const start = Date.now();
  await assert.rejects(send(API + "/repos/test/papers", {token:"private", signalOwner:job}), /rate limit/);
  assert.ok(job.resumeAt >= start + 120000);
  assert.equal(options.credentials,"omit");
  assert.equal(options.redirect,"error");
  assert.equal(options.headers.Authorization, "Bearer private");
  assert.equal(job.controller, null);
});
test("no transfers during preview, no changes during verification", async () => {
  const {run,gh,local} = fixture(undefined, {[key1]:pdf,[key2]:null});
  await gh.seed(setup.group,key2,sample("remote"));
  for (const opts of [{preview:true},{audit:true}]) {
    const r = await run(opts);
    assert.equal(r.uploads,1);
    assert.equal(r.downloads,1);
    assert.equal(local.get(key2),null);
    assert.ok(gh.calls.every(c => c.method === "GET" && !c.raw));
  }
});
test("two desktops deduplicate identical uploads, retrieve, verify, then stay idle", async () => {
  const sender = fixture(undefined, {[key1]:pdf,[key2]:pdf});
  const {gh} = sender;
  gh.tree.push({path:"README.md",type:"blob"});
  assert.equal((await sender.run()).uploaded,2);
  assert.equal(gh.calls.filter(c=>c.url.endsWith("/blobs")).length,1);
  assert.equal(gh.blobs.size,1);
  assert.equal(gh.tree.length,3);
  assert.equal(gh.tree[0].path,"README.md");
  assert.equal((await sender.run()).matched,2);
  const receiver = fixture(gh, {[key1]:null,[key2]:null});
  assert.equal((await receiver.run()).downloaded,2);
  assert.deepEqual(receiver.local.get(key1), pdf);
  assert.equal((await receiver.run({audit:true})).matched,2);
  gh.calls = [];
  assert.equal((await receiver.run()).matched,2);
  assert.ok(gh.calls.every(c => c.method === "GET" && !c.raw));
});
test("concurrent contributors merge additions with a fresh base, never force", async () => {
  const {gh,run} = fixture(undefined, {[key1]:pdf});
  gh.race = () => gh.seed(setup.group,key2,sample("concurrent"));
  assert.equal((await run()).uploaded,1);
  assert.equal(gh.tree.length,2);
  const pushes = gh.calls.filter(c=>c.method==="PATCH");
  assert.equal(pushes.length,2);
  assert.ok(pushes.every(c => c.data.force === false));
});
test("conflicting concurrent content is preserved and reported", async () => {
  const {gh,run,local} = fixture(undefined, {[key1]:pdf});
  gh.race = () => gh.seed(setup.group,key1,sample("concurrent"));
  const r = await run();
  assert.match(r.issues[0],/Concurrent/);
  assert.equal(gh.tree.length,1);
  assert.deepEqual(local.get(key1), pdf);
  assert.match((await run()).issues[0],/Different/);
});
test("existing PDFs, pending metadata, absent originals, and download-only mode", async () => {
  const {adapter,run,gh} = fixture(undefined, {[key1]:pdf,[key2]:null});
  await gh.seed(setup.group,key3,pdf);
  adapter.canUpload = () => false;
  const r = await run();
  assert.equal(r.waiting,1);
  assert.equal(r.issues.length,2);
  assert.equal(r.uploaded,0);
  assert.equal(r.downloaded,0);
  assert.ok(gh.calls.every(c => c.method === "GET"));
});
test("on-demand retrieval only fetches the requested key and cannot upload", async () => {
  const {run,gh,local} = fixture(undefined, {[key1]:pdf,[key2]:null,[key3]:null});
  await gh.seed(setup.group, key2,pdf);
  await gh.seed(setup.group, key3,pdf);
  await run({key:key1});
  assert.equal((await run({key:key2})).downloaded,1);
  assert.equal(local.get(key3),null);
  assert.ok(gh.calls.every(c => c.method === "GET"));
});
test("reject public, forked, replaced, renamed, and wrong-group repositories", async () => {
  for (const change of [{private:false},{visibility:"public"},{fork:true},{archived:true},
    {id:9},{full_name:"test/other"},{default_branch:"develop"}]) {
    const {gh,run} = fixture(undefined, {[key1]:pdf});
    await run({preview:true});
    Object.assign(gh.repo, change);
    await assert.rejects(run(), UserError);
    assert.ok(gh.calls.every(c => c.method === "GET"));
  }
  const {gh,run} = fixture(undefined, {[key1]:pdf});
  await gh.seed(123,key2,pdf);
  await assert.rejects(run(), /another group/);
  gh.truncated = true;
  await assert.rejects(run(), /Incomplete/);
  assert.equal(gh.calls.filter(c => c.method !== "GET").length,0);
});
test("malformed trees, duplicate keys, oversized files and symlinks are refused", async () => {
  const gh = new FakeGitHub();
  await gh.seed(setup.group,key1,pdf);
  const [entry] = gh.tree;
  for (const tree of [[entry,entry],[{...entry,mode:"120000"}],[{...entry,size:MAX_PDF+1}],
    [{...entry,path:"zotero-pdfs/v1/45678/../bad"}],[{...entry,sha:"error"}]]) {
    assert.throws(() => indexTree({tree,truncated:false},setup.group),UserError);
  }
});
test("corrupt downloads and unexpected blob IDs cannot create files or commits", async () => {
  const {run,gh,local} = fixture(undefined,{[key1]:null});
  await gh.seed(setup.group,key1,pdf);
  gh.blobs.set(gh.tree[0].sha,sample("other"));
  assert.match((await run()).issues[0], /integrity/);
  assert.equal(local.get(key1),null);
  const next = fixture(undefined,{[key1]:pdf});
  next.gh.corrupt = true;
  await assert.rejects(next.run(),/verification/);
  assert.equal(next.gh.commits.size,0);
});
test("more than one batch, partial retry and idempotent restart", async () => {
  const data = Object.fromEntries(Array.from({length:43},(_,i)=>[String(i).padStart(8,"A"),sample(String(i))]));
  const {run,gh,repo} = fixture(undefined,data);
  const real = repo.publish.bind(repo);
  let count = 0;
  repo.publish = (...args) => ++count === 2 ? Promise.reject(new GitHubError(503)) : real(...args);
  await assert.rejects(run(),/503/);
  assert.equal(gh.tree.length,20);
  assert.equal((await run()).uploaded,23);
  assert.equal(gh.tree.length,43);
  assert.equal((await run()).uploaded,0);
});
test("repo becomes public after preview and before the first blob", async () => {
  const {gh,run,adapter} = fixture(undefined, {[key1]:pdf});
  adapter.read = async () => { gh.repo.private = false; return pdf; };
  await assert.rejects(run(), /private/);
  assert.equal(gh.blobs.size,0);
  assert.ok(gh.calls.every(c => c.method === "GET"));
});
test("cancellation during the scan cannot post a blob", async () => {
  const {repo,run,gh,adapter} = fixture(undefined, {[key1]:pdf});
  adapter.read = async () => {repo.job.cancelled = true; return pdf;};
  await assert.rejects(run(),/Cancelled/);
  assert.ok(gh.calls.every(c => c.method === "GET"));
});
test("permission change and read-only GitHub roles stop all writes", async () => {
  const {gh,run} = fixture(undefined, {[key1]:pdf});
  gh.repo.permissions.push = false;
  const r = await run();
  assert.match(r.issues[0],/write access/);
  assert.equal(gh.blobs.size,0);
});
test("an identical concurrent upload uses the other contributor's commit", async () => {
  const {gh,run} = fixture(undefined, {[key1]:pdf});
  gh.race = () => gh.seed(setup.group,key1,pdf);
  const r = await run();
  assert.equal(r.matched,1);
  assert.equal(r.issues.length,0);
  assert.equal(gh.tree.length,1);
});
