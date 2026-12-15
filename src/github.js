// Credentials only go to GitHub. Device flow is optional for groups using an app.
const API = "https://api.github.com";
const DEVICE = "https://github.com/login/device";
const TOKEN = "https://github.com/login/oauth/access_token";
const MAX_PDF = 50 * 1024 * 1024;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
class UserError extends Error {}
class GitHubError extends UserError {
  constructor(status, retry) {
    super(!status ? "Could not reach GitHub. Check your connection and retry." : retry ? "GitHub rate limit reached. Wait before retrying." : ({
      401: "GitHub rejected the credential. Check its expiration or replace it.",
      403: "GitHub denied access. Check Contents permissions, repository rules and rate limits.",
      404: "Cannot access the repository or branch. Check the repository name, access and selected repositories.",
      409: "Repository conflict. Check that the repository has an initial commit, then retry.",
      422: "GitHub rejected the change. Check branch rules and write access, then retry."
    })[status] || "GitHub request failed (HTTP " + status + "). Try again later.");
    this.status = status;
  }
}
function check(condition, message) {
  if (!condition) throw new UserError(message);
}
function displayError(e) {
  return e instanceof UserError ? e.message : "Could not complete the operation. Check local file access and restart Zotero.";
}
function validateSetup({repo, group, client, method, folder, mirror}) {
  check(typeof repo === "string" && /^[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}$/i.test(repo)
    && !/^\.{1,2}$/.test(repo.split("/")[1]), "Enter a repository as owner/name.");
  check(Number.isSafeInteger(group) && group > 0, "Select a synced Zotero group.");
  const config = {repo, group};
  if (mirror !== undefined) {
    check(typeof mirror === "boolean","Choose a valid folder layout.");
    config.mirror = mirror;
  }
  if (folder !== undefined) config.folder = storageFolder(group,folder);
  if (method === "team" || method === "personal") return {...config, method};
  check(!method || method === "app", "Unknown sign-in method.");
  check(typeof client === "string" && /^Iv[a-zA-Z0-9.]{12,38}$/.test(client),
    "Enter the GitHub App client ID beginning with Iv. Never enter a secret or token.");
  // Older device-flow settings have no method field.
  return method ? {...config, client, method} : {...config, client};
}
function personalAuth(value, shared = false) {
  const access = typeof value === "string" ? value.trim() : "";
  const fine = /^github_pat_[A-Za-z0-9_]{20,220}$/.test(access);
  check(fine || (!shared && /^ghp_[A-Za-z0-9]{20,220}$/.test(access)), shared ?
    "Shared settings require a fine-grained token limited to this repository. Classic tokens are blocked." :
    "Enter a GitHub personal access token. Do not enter a password or team key.");
  return {access};
}
function tokenPage(repo, readOnly) {
  const url = new URL("https://github.com/settings/personal-access-tokens/new");
  url.searchParams.set("name", "Zotero PDFs");
  url.searchParams.set("contents", readOnly ? "read" : "write");
  url.searchParams.set("expires_in", "30");
  if (repo) {
    validateSetup({repo, group:1, method:"personal"});
    url.searchParams.set("target_name", repo.split("/")[0]);
  }
  return url.href;
}
function oid(sha) {
  check(typeof sha === "string" && /^[\da-f]{40}$/.test(sha), "Invalid Git object ID.");
  return sha;
}
function toBase64(bytes) {
  if (typeof bytes.toBase64 === "function") return bytes.toBase64();
  let chunks = [];
  // A multiple of 3 keeps padding at the very end.
  for (let i = 0; i < bytes.length; i += 24576) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
  }
  return chunks.join("");
}
async function digest(algorithm, bytes) {
  let hash = await crypto.subtle.digest(algorithm, bytes);
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
}
async function gitHash(bytes) {
  const header = new TextEncoder().encode("blob " + bytes.length + "\0");
  const content = new Uint8Array(header.length + bytes.length);
  content.set(header);
  content.set(bytes, header.length);
  return digest("SHA-1", content);
}
function validPDF(bytes) {
  return bytes.length > 8 && bytes.length <= MAX_PDF &&
    String.fromCharCode(...bytes.subarray(0, 1024)).includes("%PDF-") &&
    String.fromCharCode(...bytes.subarray(-4096)).includes("%%EOF");
}

// Keep network failures and server-provided error bodies (which might echo
// private information) out of Zotero's logs and the settings pane.
async function send(url, {method = "GET", data, token, raw, signalOwner} = {}) {
  const headers = { Accept: raw ? "application/vnd.github.raw+json" : "application/json" };
  if (token) {
    check(url.startsWith(API + "/repos/"), "Unexpected API origin.");
    headers.Authorization = "Bearer " + token;
    headers["X-GitHub-Api-Version"] = "2026-03-10";
    if (!raw) headers.Accept = "application/vnd.github+json";
  } else {
    check(url === DEVICE + "/code" || url === TOKEN, "Unexpected sign-in address.");
  }
  if (data) headers["Content-Type"] = "application/json";
  const win = Zotero.getMainWindow();
  check(win, "Open a Zotero library window and try again.");
  const controller = new win.AbortController();
  if (signalOwner) signalOwner.controller = controller;
  const timer = setTimeout(() => controller.abort(), 120000);
  try {
    const response = await fetch(url, {
      method, headers, body: data ? JSON.stringify(data) : undefined,
      credentials: "omit", cache: "no-store", redirect: "error", signal: controller.signal
    });
    if (!response.ok) {
      const retry = response.headers.get("Retry-After");
      const exhausted = response.headers.get("X-RateLimit-Remaining") === "0";
      if (signalOwner && (retry || exhausted || response.status === 429)) {
        signalOwner.resumeAt = Math.max(Date.now() + (Number(retry) || 60) * 1000,
          exhausted ? Number(response.headers.get("X-RateLimit-Reset") || 0) * 1000 : 0);
      }
      throw new GitHubError(response.status, retry || exhausted || response.status === 429);
    }
    if (!raw) return await response.json();
    check(Number(response.headers.get("Content-Length")) <= MAX_PDF, "PDF exceeds 50 MiB.");
    return new Uint8Array(await response.arrayBuffer());
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new GitHubError(0);
  } finally {
    clearTimeout(timer);
    if (signalOwner) signalOwner.controller = null;
  }
}
function credentials(result) {
  check(/^ghu_[a-zA-Z0-9_]+$/.test(result.access_token),
    "GitHub did not issue an app token. Check device flow or sign in again.");
  return {
    access: result.access_token, refresh: result.refresh_token,
    expires: result.expires_in ? Date.now() + result.expires_in * 1000 : 0
  };
}
async function signIn(client, showCode, job, request = send, sleep = pause) {
  const post = (url, data) => request(url, {method: "POST", data, signalOwner: job});
  const code = await post(DEVICE + "/code", {client_id: client});
  check(code.verification_uri === DEVICE && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code.user_code)
    && code.device_code && code.expires_in > 0, "Check the GitHub App client ID and enable device flow.");
  const end = Date.now() + code.expires_in * 1000;
  let delay = Math.max(code.interval || 5, 5);
  job.check();
  showCode(code.user_code);
  while (Date.now() < end) {
    await sleep(delay * 1000);
    job.check();
    if (Date.now() >= end) break;
    const result = await post(TOKEN, {
      client_id: client, device_code: code.device_code,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code"
    });
    if (result.error === "authorization_pending") continue;
    if (result.error === "slow_down") { delay = Math.max(delay + 5, result.interval || 0); continue; }
    if (result.error === "expired_token") break;
    check(!result.error, "Sign-in declined or unavailable. Check your app and try again.");
    return credentials(result);
  }
  throw new UserError("The device code expired. Start sign-in again.");
}

// An empty setup field keeps the original location. A custom path is exact.
function defaultFolder(group) {
  return "zotero-pdfs/v1/" + group;
}
function storageFolder(group, input) {
  if (input === undefined || input === "") return defaultFolder(group);
  check(typeof input === "string", "Enter a repository folder.");
  const name = input.normalize("NFC");
  const segments = name.split("/");
  check(segments.length <= 16 && new TextEncoder().encode(name).length <= 400 &&
    segments.every(s => s.length && !s.startsWith(".") && !s.endsWith(".") && s === s.trim() &&
      !/[\\:*?"<>|\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s) &&
      !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s) &&
      new TextEncoder().encode(s).length <= 200),
    "Use a relative folder such as Literature/Papers. Avoid hidden folders, empty segments and reserved characters.");
  check(!/^zotero-pdfs\/v1(?:\/|$)/i.test(name) || name === defaultFolder(group),
    "That path is reserved for the original Zotero storage layout.");
  return name;
}
function safeTitle(value, limit = 136, fallback = "Untitled attachment") {
  let text = String(value || "").normalize("NFC")
    .replace(/[\\/:*?"<>|\p{C}\p{Z}]+/gu, " ").replace(/\s+/g," ").replace(/^[. ]+|[. ]+$/g,"");
  if (/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(text)) text = "_" + text;
  const encoder = new TextEncoder();
  let short = "", length = 0;
  for (const char of text) {
    length += encoder.encode(char).length;
    if (length > limit) break;
    short += char;
  }
  return short.replace(/[. ]+$/g,"") || fallback;
}
function remotePath(group, key, hash, title, folder) {
  check(Number.isSafeInteger(group) && group > 0 && /^[A-Z0-9]{8}$/.test(key) &&
    /^[a-f0-9]{64}$/.test(hash), "Invalid PDF identity.");
  return storageFolder(group, folder) + "/" + safeTitle(title) + " - Z" + group + "-" + key + "-" + hash + ".pdf";
}
const foldPath = value => value.normalize("NFC").toLowerCase();
// An explicit root lets a new desktop distinguish a library with only one
// nonempty subcollection from an older, single-folder repository.
const COLLECTION_MARKER = ".zotero-collections.json";
function markerText(group, libraryVersion) {
  check(Number.isSafeInteger(libraryVersion) && libraryVersion >= 0, "Invalid Zotero library version.");
  return JSON.stringify({format:"zotero-collections/1", group, libraryVersion}) + "\n";
}
function subfolder(value) {
  if (value === "") return value; // Unfiled papers sit directly in the chosen root.
  check(typeof value === "string" && value.length && value.split("/").length <= 64 &&
    new TextEncoder().encode(value).length <= 3000 &&
    value.split("/").every(part => part && safeTitle(part) === part && !part.startsWith(".")),
    "Unsafe or excessively long collection path. Check collection names and nesting.");
  return value;
}
function pdfPaths(config, change) {
  const {group,folder} = config;
  const full = remotePath(group,change.key,change.hash,change.title,folder);
  if (!config.mirror) return [full];
  const file = full.slice(full.lastIndexOf("/")+1);
  const parent = storageFolder(group,folder);
  const names = change.subfolders || [""];
  check(Array.isArray(names) && names.length, "Missing PDF destination.");
  const paths = [...new Set(names.map(s => subfolder(s) ? parent+"/"+s+"/"+file : full))].sort();
  check(new Set(paths.map(foldPath)).size === paths.length, "Ambiguous collection names.");
  return paths;
}
const samePaths = (a,b) => a.length === b.length && a.every((path,i) => path === b[i]);
function repositoryLayout(tree, group) {
  check(tree.truncated === false && Array.isArray(tree.tree), "Incomplete Git tree. No changes made.");
  const records = new Map(), paths = new Map(), folders = new Set();
  let activeFolder, marker;
  for (const entry of tree.tree) {
    const path = entry.path;
    check(typeof path === "string" && path.length, "Invalid Git path.");
    const normalized = foldPath(path);
    paths.set(normalized, paths.has(normalized) ? null : entry);
    if (normalized.split("/").at(-1) === COLLECTION_MARKER) {
      check(!marker && path.endsWith("/"+COLLECTION_MARKER) &&
        entry.type === "blob" && entry.mode === "100644" &&
        Number.isSafeInteger(entry.size) && entry.size > 0 && entry.size <= 256,
        "Invalid or duplicate Zotero collections marker. Check the repository.");
      marker = entry;
      activeFolder = path.slice(0,-COLLECTION_MARKER.length-1);
      check(storageFolder(group,activeFolder) === activeFolder, "Invalid Zotero collection root.");
      oid(entry.sha);
    }
    if (entry.type === "tree") {
      try { if (storageFolder(group,path) === path) folders.add(path); } catch {}
    }
  }
  for (const entry of tree.tree) {
    if (entry === marker || entry.type === "tree") continue;
    const path = entry.path, last = path.lastIndexOf("/");
    const folder = path.substring(0,last), file = path.slice(last+1);
    const legacy = /^zotero-pdfs\/v1\/(\d+)\/([A-Z0-9]{8})-([a-f0-9]{64})\.pdf$/.exec(path);
    const named = /^(.*) - Z(\d+)-([A-Z0-9]{8})-([a-f0-9]{64})\.pdf$/u.exec(file);
    if (!legacy && !named) {
      check(!path.startsWith("zotero-pdfs/v1/") &&
        !/ - Z\d+-[a-z0-9]{8}-.*\.pdf$/i.test(file), "Unexpected Zotero PDF layout. Check the repository.");
      continue;
    }
    const [groupText,key,hash] = legacy ? legacy.slice(1) : named.slice(2);
    check(groupText === String(group), "This repository contains another group. Use a dedicated repository.");
    check(folder && (!named || safeTitle(named[1]) === named[1]) &&
      entry.type === "blob" && entry.mode === "100644" && paths.get(foldPath(path)) === entry,
      "Unsafe managed PDF path or file type.");
    let relative = "";
    if (marker) {
      check(named && (folder === activeFolder || folder.startsWith(activeFolder+"/")),
        "Managed PDFs found outside the Zotero collection root. Check the repository.");
      relative = subfolder(folder.slice(activeFolder.length+1));
    } else {
      check(storageFolder(group,folder) === folder, "Unsafe managed PDF path or file type.");
      check(!activeFolder || activeFolder === folder,
        "This group has PDFs in multiple folders without a collections marker. Check the repository.");
      activeFolder = folder;
    }
    checkDestination({paths},folder);
    check(Number.isSafeInteger(entry.size) && entry.size > 0 && entry.size <= MAX_PDF,
      "Invalid size for " + key + ". The limit is 50 MiB per PDF.");
    let record = records.get(key);
    if (record) {
      check(marker && record.hash === hash && record.sha === entry.sha && record.size === entry.size &&
        record.title === named?.[1], "Multiple versions for attachment " + key + ". Resolve the conflict first.");
    } else {
      record = {key,hash,sha:oid(entry.sha),size:entry.size,title:named?.[1],paths:[],subfolders:[]};
      records.set(key,record);
    }
    record.paths.push(path);
    record.subfolders.push(relative);
  }
  for (const record of records.values()) {
    record.path = record.paths.sort()[0];
    record.subfolders.sort();
  }
  if (activeFolder) folders.add(activeFolder);
  return {records, activeFolder, paths, marker, mirror:!!marker, folders:[...folders].sort()};
}
function indexTree(tree, group) {
  return repositoryLayout(tree,group).records;
}
function checkDestination(snapshot, folder, removed) {
  const parts = folder.split("/");
  for (let i=1; i<=parts.length; i++) {
    const path = parts.slice(0,i).join("/");
    const existing = snapshot.paths.get(foldPath(path));
    if (existing === undefined || (existing?.type === "tree" && existing.path === path)) continue;
    // Allow a case-only rename if every file under the old spelling is
    // changing in the same commit. Never move an unrelated file.
    if (removed && existing?.type === "tree") {
      const prefix = existing.path+"/";
      const under = [...snapshot.paths.values()].filter(e=>e && e.type!=="tree" && e.path.startsWith(prefix));
      if (under.length && under.every(e=>removed.has(e.path))) continue;
    }
    throw new UserError("The folder conflicts with a file, symbolic link or differently spelled folder.");
  }
}
function layoutChanged(snapshot,config) {
  return !!snapshot.activeFolder && (snapshot.activeFolder !== storageFolder(config.group,config.folder) ||
    snapshot.mirror !== !!config.mirror);
}

// A record can have many tree entries but only one content identity. Validate
// every change before writing, including moves that retain some old paths.
function planTree(snapshot,config,updates) {
  const removed = new Set(), added = new Map(), targets = new Map();
  for (const change of updates) {
    const record = snapshot.records.get(change.key);
    const before = record?.paths || [], after = pdfPaths(config,change);
    if (samePaths(before,after)) continue;
    check(!record || (record.sha === change.sha && record.hash === change.hash),
      "Cannot replace PDF contents during a folder move.");
    const old = new Set(before), next = new Set(after);
    for (const path of old) if (!next.has(path)) {
      check(snapshot.paths.get(foldPath(path))?.sha === change.sha, "PDF changed before the move.");
      removed.add(path);
    }
    for (const path of next) if (!old.has(path)) {
      check(!added.has(path), "Duplicate destination in folder change.");
      added.set(path,oid(change.sha));
    }
    targets.set(change.key,{paths:after,sha:change.sha});
  }
  const tree = [];
  const files = new Set([...added.keys()].map(foldPath));
  check(files.size === added.size, "Duplicate filename in the proposed collection layout.");
  const directories = new Map();
  for (const [path,sha] of added) {
    const parts = path.split("/");
    for (let i=1;i<parts.length;i++) {
      const prefix = parts.slice(0,i).join("/"), normalized = foldPath(prefix);
      check(!files.has(normalized) && (!directories.has(normalized) || directories.get(normalized)===prefix),
        "A collection name conflicts with another file or folder.");
      directories.set(normalized,prefix);
    }
    checkDestination(snapshot,path.slice(0,path.lastIndexOf("/")),removed);
    const existing = snapshot.paths.get(foldPath(path));
    check(existing === undefined || (existing && removed.has(existing.path)),
      "Cannot move this PDF without overwriting an existing path.");
    tree.push({path,mode:"100644",type:"blob",sha});
  }
  for (const path of removed) tree.push({path,mode:"100644",type:"blob",sha:null});
  return {tree,targets,count:targets.size};
}
function containsTargets(records,targets) {
  for (const [key,target] of targets) {
    const current = records.get(key);
    if (current?.sha !== target.sha || !samePaths(current.paths,target.paths)) return false;
  }
  return true;
}
function planMove(snapshot,config,titles,filing={}) {
  const root = storageFolder(config.group,config.folder);
  checkDestination(snapshot,root);
  const changing = layoutChanged(snapshot,config);
  const updates = [];
  let renamed = 0, refiled = 0;
  for (const record of snapshot.records.values()) {
    if (!changing && !titles.has(record.key)) continue;
    const title = record.title && record.title !== "Untitled attachment" ?
      record.title : titles.get(record.key) || record.title;
    const subfolders = config.mirror ? filing.folders?.get(record.key) || record.subfolders : [""];
    if (title && title !== record.title) renamed++;
    if (!samePaths(record.subfolders,subfolders)) refiled++;
    if (changing || title !== record.title || !samePaths(record.subfolders,subfolders)) {
      updates.push({...record,title,subfolders});
    }
  }
  return {...planTree(snapshot,config,updates),renamed,refiled,changing};
}

class Repository {
  constructor(config, auth, job, save, request = send, sleep = pause) {
    this.config = config;
    this.auth = auth;
    this.job = job;
    this.save = save;
    this.request = request;
    this.sleep = sleep;
  }
  async call(path, method = "GET", data, raw = false) {
    const {config, job} = this;
    job.check();
    if (this.auth.expires && Date.now() + 60000 >= this.auth.expires) {
      check(this.auth.refresh, "Sign in again to renew your session.");
      const renewed = await this.request(TOKEN, {method: "POST", signalOwner: job, data: {
        client_id: config.client, grant_type: "refresh_token", refresh_token: this.auth.refresh
      }});
      job.check();
      this.auth = credentials(renewed);
      await this.save(this.auth);
    }
    if (method !== "GET") {
      // Serialize content generation. GitHub has secondary write limits.
      const wait = (job.nextWrite || 0) - Date.now();
      if (wait > 0) await this.sleep(wait);
      job.nextWrite = Date.now() + 1250;
    }
    job.check();
    const response = await this.request(API + "/repos/" + config.repo + path, {
      method, data, raw, token: this.auth.access, signalOwner: job
    });
    job.check();
    return response;
  }
  async verify() {
    const repo = await this.call("");
    const c = this.config;
    check(repo.private === true && repo.visibility === "private" && !repo.fork && !repo.archived
      && !repo.disabled, "Use a private, active, non-fork repository. No sync allowed.");
    check(Number.isSafeInteger(repo.id) && repo.id > 0 && repo.full_name.toLowerCase() === c.repo.toLowerCase()
      && (!c.id || c.id === repo.id), "Repository identity changed. Reconnect and verify it.");
    check(repo.default_branch && (!c.branch || c.branch === repo.default_branch),
      "Default branch changed. Reconnect after checking the repository.");
    c.id = repo.id;
    c.branch = repo.default_branch;
    this.branch = c.branch.split("/").map(encodeURIComponent).join("/");
    this.canPush = repo.permissions?.push !== false;
  }
  async snapshot({discover = false} = {}) {
    await this.verify();
    const ref = await this.call("/git/ref/heads/" + this.branch);
    const head = oid(ref.object.sha);
    const commit = await this.call("/git/commits/" + head);
    const base = oid(commit.tree.sha);
    const tree = await this.call("/git/trees/" + base + "?recursive=1");
    const snapshot = {head, base, ...repositoryLayout(tree, this.config.group)};
    if (snapshot.marker) {
      const marker = snapshot.marker;
      const bytes = await this.call("/git/blobs/"+marker.sha,"GET",undefined,true);
      let version;
      try { version = JSON.parse(new TextDecoder().decode(bytes)).libraryVersion; } catch {}
      check(bytes.length === marker.size && await gitHash(bytes) === marker.sha &&
        Number.isSafeInteger(version) && new TextDecoder().decode(bytes) === markerText(this.config.group,version),
        "Invalid Zotero collections marker. Check the group and storage folder.");
      snapshot.libraryVersion = version;
    }
    if (!discover) {
      const folder = storageFolder(this.config.group,this.config.folder);
      checkDestination(snapshot, folder);
      check(!layoutChanged(snapshot,this.config),
        "GitHub PDFs moved or the folder layout changed. Sync Zotero or select Change folder.");
    }
    return snapshot;
  }
  async download(record) {
    const bytes = await this.call("/git/blobs/" + oid(record.sha), "GET", undefined, true);
    check(bytes.length === record.size && validPDF(bytes) &&
      await digest("SHA-256", bytes) === record.hash && await gitHash(bytes) === record.sha,
      "PDF integrity check failed for " + record.key + ". No file written.");
    return bytes;
  }
  async upload(bytes) {
    const expected = await gitHash(bytes);
    // Re-check visibility for each PDF, including during long initial imports.
    await this.verify();
    check(this.canPush, "Repository write access is unavailable.");
    const result = await this.call("/git/blobs", "POST", {content: toBase64(bytes), encoding: "base64"});
    check(result.sha === expected, "GitHub blob verification failed. Nothing committed.");
    return expected;
  }
  async commitTree(snapshot, tree, message, guard) {
    check(this.canPush, "Repository write access is unavailable.");
    guard?.();
    const created = await this.call("/git/trees", "POST", {base_tree: snapshot.base, tree});
    const commit = await this.call("/git/commits", "POST", {
      message, tree: oid(created.sha), parents: [snapshot.head]
    });
    await this.verify();
    check(this.canPush, "Repository write access changed.");
    guard?.();
    await this.call("/git/refs/heads/" + this.branch, "PATCH", {sha: oid(commit.sha), force: false});
    return this.snapshot();
  }
  path(change) {
    return pdfPaths(this.config,change)[0];
  }
  async writePaths(snapshot,plan,message,guard,version) {
    const {config} = this;
    const {tree,targets} = plan;
    const root = storageFolder(config.group,config.folder);
    const markerPath = config.mirror ? root+"/"+COLLECTION_MARKER : null;
    const prior = snapshot.marker;
    // The marker is created with the first PDF. It contains no credentials.
    // Moving the root, retiring the marker and all path edits are atomic.
    if (markerPath) {
      version = version ?? snapshot.libraryVersion ?? 0;
      check(version >= (snapshot.libraryVersion || 0),"Run Zotero data sync before updating collection folders.");
      if (prior?.path !== markerPath || snapshot.libraryVersion !== version) {
        check(prior?.path === markerPath || !snapshot.paths.has(foldPath(markerPath)),
          "The collections marker would overwrite an existing file.");
        tree.push({path:markerPath,mode:"100644",type:"blob",content:markerText(config.group,version)});
      }
    }
    if (prior && prior.path !== markerPath) tree.push({path:prior.path,mode:"100644",type:"blob",sha:null});
    if (!tree.length) return snapshot;
    const latest = await this.commitTree(snapshot,tree,message,guard);
    check(containsTargets(latest.records,targets),"Could not verify the new commit. Run Sync now again.");
    return latest;
  }
  async publish(snapshot, changes, version, guard) {
    check(changes.length && changes.every(c => !snapshot.records.has(c.key)),
      "Refusing to overwrite an existing attachment.");
    const plan = planTree(snapshot,this.config,changes);
    return this.writePaths(snapshot,plan,"Add " + changes.length + " Zotero PDF attachment(s)",guard,version);
  }
  async relocate(snapshot, titles, guard, filing={}, preview) {
    const plan = planMove(snapshot,this.config,titles,filing);
    if (preview) {
      check(plan.count === preview.size && containsTargets(plan.targets,preview),
        "Zotero collections changed. Preview the move again before saving.");
    }
    if (!plan.count && !plan.changing) return {snapshot, count:0, renamed:0, refiled:0};
    const message = (plan.changing ? "Move " : "Organize ") + plan.count + " Zotero PDF attachment(s)";
    const latest = await this.writePaths(snapshot,plan,message,guard,filing.version);
    return {snapshot:latest, count:plan.count, renamed:plan.renamed, refiled:plan.refiled};
  }
}
