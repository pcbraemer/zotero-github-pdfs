// Memory-only substitute for GitHub's HTTPS service. Never packaged in dist/.
class FakeGitHub {
  constructor() {
    this.calls = [];
    this.blobs = new Map();
    this.tree = [];
    this.pending = new Map();
    this.commits = new Map();
    this.rev = 0;
    this.advance();
    this.repo = {id: 42, full_name: "test/papers", private: true, visibility: "private",
      default_branch: "main", permissions: {push: true}};
    this.grants = [{access_token: "ghu_example", refresh_token: "ghr_example", expires_in: 28800}];
  }
  get pdfs() { return this.tree.filter(entry=>entry.path.endsWith(".pdf")); }
  get marker() { return this.tree.find(e=>e.path.endsWith("/.zotero-collections.json")); }
  id() { return (++this.rev).toString(16).padStart(40, "0"); }
  advance() {
    this.head = this.id();
    this.base = this.id();
  }
  async seed(group, key, bytes, folder, title) {
    const sha = await gitHash(bytes);
    this.blobs.set(sha, bytes);
    const hash = await digest("SHA-256", bytes);
    this.tree.push({path: remotePath(group, key, hash, title, folder), type: "blob", mode: "100644", sha, size: bytes.length});
    this.advance();
  }
  async request(url, options) {
    const {method, data, token, raw} = options;
    this.calls.push({method, url, data, token, raw});
    if (url === DEVICE + "/code") {
      if (token || !data.client_id || method !== "POST") throw Error("Bad device request");
      return {device_code: "device", user_code: "ABCD-1234", verification_uri: DEVICE, interval: 5, expires_in: 300};
    }
    if (url === TOKEN) {
      if (token || data.client_secret || method !== "POST") throw Error("Bad code exchange");
      return this.grants.shift() || {error: "expired_token"};
    }
    const root = API + "/repos/test/papers";
    if (!token || !url.startsWith(root)) throw Error("Wrong target");
    const path = url.slice(root.length);
    if (!path && method === "GET") return this.repo;
    if (path === "/git/ref/heads/main" && method === "GET") return {object: {sha: this.head}};
    if (path === "/git/commits/" + this.head && method === "GET") return {tree: {sha: this.base}};
    if (path === "/git/trees/" + this.base + "?recursive=1" && method === "GET") {
      const names = new Set(this.directories || []);
      for (const item of this.tree) {
        const parts = item.path.split("/");
        for (let i=1;i<parts.length;i++) names.add(parts.slice(0,i).join("/"));
      }
      const directories = [...names].map(path => ({type:"tree",mode:"040000",path}));
      return {tree: [...directories,...this.tree], truncated: !!this.truncated};
    }
    if (path.startsWith("/git/blobs/") && method === "GET" && raw) {
      return this.blobs.get(path.split("/").pop());
    }
    if (path === "/git/blobs" && method === "POST") {
      if (data.encoding !== "base64") throw Error("Wrong blob encoding");
      const bytes = Uint8Array.from(atob(data.content), c => c.charCodeAt(0));
      const sha = await gitHash(bytes);
      this.blobs.set(sha, bytes);
      return {sha: this.corrupt ? this.id() : sha};
    }
    if (path === "/git/trees" && method === "POST") {
      if (data.base_tree !== this.base) throw new GitHubError(409);
      const sha = this.id();
      const removals = new Set(data.tree.filter(i => i.sha === null).map(i => i.path));
      const additions = [];
      const replaced = new Set();
      for (const item of data.tree) {
        if (item.sha === null) continue;
        if (item.content !== undefined) {
          if (!item.path.endsWith("/.zotero-collections.json")) throw Error("Unexpected metadata file");
          const bytes = new TextEncoder().encode(item.content), id = await gitHash(bytes);
          this.blobs.set(id,bytes);
          replaced.add(item.path);
          additions.push({path:item.path,mode:item.mode,type:item.type,sha:id,size:bytes.length});
          continue;
        }
        if (this.tree.some(i => i.path === item.path) || !this.blobs.has(item.sha)) throw Error("Unsafe tree");
        additions.push({...item, size: this.blobs.get(item.sha).length});
      }
      const kept = this.tree.filter(i=>!removals.has(i.path) && !replaced.has(i.path));
      const next = [...kept,...additions];
      for (const path of removals) {
        const original = this.tree.find(i => i.path === path);
        if (!original || (!path.endsWith("/.zotero-collections.json") && !next.some(i => i.sha === original.sha))) {
          throw Error("Deletion without a matching move");
        }
      }
      if (new Set(next.map(e=>e.path)).size !== next.length) throw Error("Duplicate tree path");
      this.pending.set(sha,next);
      return {sha};
    }
    if (path === "/git/commits" && method === "POST") {
      const sha = this.id();
      this.commits.set(sha, data);
      return {sha};
    }
    if (path === "/git/refs/heads/main" && method === "PATCH") {
      const commit = this.commits.get(data.sha);
      if (data.force !== false) throw Error("Force push attempted");
      if (this.race) {
        const callback = this.race;
        this.race = null;
        await callback();
      }
      if (commit.parents[0] !== this.head) throw new GitHubError(422);
      this.head = data.sha;
      this.base = commit.tree;
      this.tree = this.pending.get(commit.tree);
      return {object: {sha: this.head}};
    }
    throw Error("Unsupported GitHub call " + method + " " + path);
  }
  async fetch(url, opts) {
    if (opts.credentials !== "omit" || opts.redirect !== "error" || !opts.signal || opts.cache !== "no-store")
      throw Error("Unexpected request options");
    const response = await this.request(url, {
      method: opts.method, data: opts.body && JSON.parse(opts.body),
      token: opts.headers.Authorization?.split(" ")[1],
      raw: opts.headers.Accept === "application/vnd.github.raw+json"
    });
    return {ok: true, headers: {get: () => null}, json: async () => response, arrayBuffer: async () => response.buffer};
  }
}
