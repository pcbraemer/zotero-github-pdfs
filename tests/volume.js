"use strict";
// Two in-memory peers. Generate on demand to bound memory, using real hashes,
// Base64 transfers and tree updates with network delays removed.
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const source = ["../src/github.js", "../src/sync.js", "fake-github.js"].map(p =>
  readFileSync(path.join(__dirname, p), "utf8")).join("\n");
const {Repository, PaperSync, FakeGitHub, digest} =
  new Function(source + "\nreturn {Repository, PaperSync, FakeGitHub, digest}")();
const n = 250, size = 2 * 1024 * 1024;
const items = Array.from({length:n}, (_, id) => ({key:String(id).padStart(8, "A"), id}));
function generate(id) {
  const b = Buffer.alloc(size, id);
  b.write("%PDF-1.6\n", 0);
  b.write("\n%%EOF", size-6);
  return b;
}
async function run() {
  const gh = new FakeGitHub();
  const ids = new Map();
  gh.blobs = {
    has(sha) { return ids.has(sha); },
    set(sha,bytes) { ids.set(sha,bytes.length===size ? bytes[20] : bytes); },
    get(sha) {
      const value=ids.get(sha);
      if (typeof value !== "number") return value;
      return generate(value);
    }
  };
  const ops = {};
  async function transport(url, args) {
    if (args.method === "POST" && url.endsWith("/blobs")) blobWrites++;
    const data = await gh.request(url, args);
    if (args.method === "GET" && args.raw && data.length === size) pdfReads++;
    gh.calls.length = 0;
    ops[args.method] = 1 + (ops[args.method] || 0);
    return data;
  }
  let blobWrites = 0, pdfReads = 0;
  const filing = async () => ({version:10,folders:new Map(items.map(item=>
    [item.key,["Reading list","Studies/Area "+item.id%10]]))});
  function peer(adapter) {
    const repository = new Repository({repo:gh.repo.full_name,group:12345,folder:"Group literature",mirror:true}, {access:"test"},
      {check() {}}, async () => {}, transport, async () => {});
    return new PaperSync(repository, {list:async () => items,filing, ...adapter});
  }
  const sender = peer({
    canUpload: () => true,
    title: item => "Study " + item.id,
    inspect: async () => null,
    canRetrieve: () => true,
    retrieve: async item => ({size, hash: await digest("SHA-256", generate(item.id))}),
    read: async item => generate(item.id)
  });
  const receiver = peer({
    canUpload: () => false,
    inspect: async () => null,
    async writeNew(item, bytes) { assert.ok(generate(item.id).equals(bytes)); }
  });
  const upload = await sender.run();
  assert.equal(upload.uploaded, n);
  assert.equal(gh.pdfs.length, 2*n);
  assert.equal(pdfReads,n);
  assert.equal(upload.folderCount,11);
  assert.equal(upload.extraPaths,n);
  assert.equal(upload.issues.length,0);
  assert.equal(upload.verified,n);
  const old = await sender.repo.snapshot();
  sender.repo.config.folder = receiver.repo.config.folder = "Research/Papers";
  const move = await sender.repo.relocate(old,new Map());
  assert.equal(move.count,n);
  assert.equal(gh.pdfs.filter(e=>e.path.startsWith("Research/Papers/Reading list/Study ")).length,n);
  assert.equal(gh.pdfs.filter(e=>e.path.startsWith("Research/Papers/Studies/Area ")).length,n);
  assert.equal(new Set(gh.pdfs.map(e=>e.sha)).size,n);
  assert.equal(pdfReads,n);
  assert.equal(blobWrites,n);
  const download = await receiver.run();
  assert.equal(download.downloaded,n);
  assert.equal(download.issues.length,0);
  assert.equal(pdfReads,2*n);
  assert.equal(ops.PATCH,1+Math.ceil(n/20));
  console.log({MiB:n*size/1048576,recovered:upload.recovered,uploaded:upload.uploaded,verified:upload.verified,moved:move.count,pdfPaths:gh.pdfs.length,blobWrites,pdfReads,downloaded:download.downloaded,requests:ops,
    errors:download.issues.length+upload.issues.length,peakMiB:Math.round(process.resourceUsage().maxRSS/1024)});
}
run().catch(e => {console.error(e);process.exitCode=1;});
