// Each attachment key maps to one piece of content, even when it appears
// under several collection paths.
class PaperSync {
  constructor(repo, files, progress = () => {}) {
    this.repo = repo;
    this.files = files;
    this.progress = progress;
  }

  async scan(snapshot, {key, audit = false} = {}) {
    const plan = {uploads: [], downloads: [], cloud: [], titles: new Map(),
      issues: [], matched: 0, bytes: 0, waiting: 0};
    const items = await this.files.list(key);
    const mirror = !!this.repo.config.mirror;
    const filing = mirror && !key ? await this.files.filing(items) : {folders:new Map()};
    plan.filing = filing;
    plan.stale = !key && mirror && filing.version < (snapshot.libraryVersion || 0);
    // A client at the same server revision with no pending edits may not
    // have seen a collaborator's latest local filing change yet.
    if (!key && mirror && !layoutChanged(snapshot,this.repo.config)) {
      for (const [id,record] of snapshot.records) {
        if (!filing.folders.has(id)) continue;
        if (plan.stale || (filing.version > 0 && filing.version === snapshot.libraryVersion &&
          filing.edits && !filing.edits.has(id))) {
          filing.folders.set(id,record.subfolders);
        }
      }
    }
    const keys = new Set(items.map(item => item.key));
    if (!key) for (const id of snapshot.records.keys()) if (!keys.has(id)) plan.waiting++;
    for (const [i, item] of items.entries()) {
      this.repo.job.check();
      if (i % 10 === 0) this.progress("Checking PDF " + (i + 1) + " of " + items.length);
      const record = snapshot.records.get(item.key);
      try {
        const title = this.files.title?.(item);
        if (title) plan.titles.set(item.key,title);
        const local = await this.files.inspect(item, audit);
        if (!local && !record) {
          if (this.files.canRetrieve?.(item)) plan.cloud.push(item);
          else plan.issues.push(item.key + " · Missing on this computer and in the repository");
        } else if (!local) {
          plan.downloads.push({item, record});
        } else if (!record) {
          if (!this.files.canUpload() || !this.repo.canPush) {
            plan.issues.push(item.key + " · Upload needs file editing and repository write access");
          } else {
            plan.uploads.push({item, hash: local.hash});
            plan.bytes += local.size;
          }
        } else if (local.hash !== record.hash || local.size !== record.size) {
          plan.titles.delete(item.key);
          plan.issues.push(item.key + " · Different contents. Neither copy was changed");
        } else {
          if (audit) await this.repo.download(record);
          plan.matched++;
        }
      } catch (e) {
        if (e instanceof GitHubError || this.repo.job.cancelled) throw e;
        plan.titles.delete(item.key);
        plan.issues.push(item.key + " · " + displayError(e));
      }
    }
    return plan;
  }

  async run({preview = false, key, audit = false, snapshot} = {}) {
    if (!snapshot) snapshot = await this.repo.snapshot();
    const plan = await this.scan(snapshot, {key, audit});
    const result = {
      uploads: plan.uploads.length, downloads: plan.downloads.length, issues: plan.issues,
      matched: plan.matched, bytes: plan.bytes, waiting: plan.waiting, uploaded: 0, downloaded: 0
    };
    result.fromZotero = plan.cloud.length;
    result.recovered = result.verified = result.renamed = 0;
    const writable = () => this.files.canUpload() && this.repo.canPush;
    const {filing} = plan;
    const config = this.repo.config;
    result.refiled = 0;
    result.stale = plan.stale;
    if (config.mirror && !key) {
      const folders = [...filing.folders.values()].flat();
      result.folderCount = new Set(folders.filter(Boolean)).size;
      result.extraPaths = folders.length - filing.folders.size;
    }
    if (preview || audit) {
      const first = plan.uploads[0];
      const id = first?.item.key || plan.titles.keys().next().value;
      const record = snapshot.records.get(id);
      const hash = first?.hash || record?.hash;
      if (id && hash) {
        result.example = this.repo.path({key:id,hash,title:record?.title || plan.titles.get(id)}).split("/").at(-1);
      }
      result.exampleFolders = filing.folders.get(id) || [];
      if (writable() && !plan.stale) {
        const changes = planMove(snapshot,config,plan.titles,filing);
        result.renamed = changes.renamed;
        result.refiled = changes.refiled;
        result.moves = changes.count;
        if (changes.changing) result.targets = changes.targets;
      }
      return result;
    }
    const recovered = new Map();
    for (const [i,item] of plan.cloud.entries()) {
      this.repo.job.check();
      this.progress("Retrieving from Zotero Storage " + (i + 1) + " of " + plan.cloud.length);
      try {
        const local = await this.files.retrieve(item,this.repo.job);
        this.repo.job.check();
        result.recovered++;
        if (key) continue;
        if (!writable()) {
          result.issues.push(item.key + " · Retrieved locally. A contributor with write access must sync it to GitHub");
          continue;
        }
        recovered.set(item.key,local.hash);
        plan.uploads.push({item,hash:local.hash});
        result.uploads++;
      } catch (e) {
        this.repo.job.check();
        result.issues.push(item.key + " · " + displayError(e));
      }
    }
    for (const [i, {item, record}] of plan.downloads.entries()) {
      this.progress("Downloading " + (i + 1) + " of " + plan.downloads.length);
      try {
        const bytes = await this.repo.download(record);
        this.repo.job.check();
        await this.files.writeNew(item, bytes, record.hash, {job:this.repo.job});
        result.downloaded++;
      } catch (e) {
        if (e instanceof GitHubError || this.repo.job.cancelled) throw e;
        plan.titles.delete(item.key);
        result.issues.push(item.key + " · " + displayError(e));
      }
    }
    if (key) return result; // Opening a paper must never upload a file.
    // Never reorganize the repository from an older local Zotero library.
    if (plan.stale && writable()) return result;
    const guard = () => check(writable(),"Group file editing permission changed.");
    if (writable() && snapshot.records.size) {
      this.progress("Checking PDF names and collection folders…");
      const moved = await this.repo.relocate(snapshot,plan.titles,guard,filing);
      snapshot = moved.snapshot;
      result.renamed = moved.renamed;
      result.refiled = moved.refiled;
    }
    const known = new Map(Array.from(snapshot.records.values(), r => [r.hash, r.sha]));
    const pending = plan.uploads.slice();
    while (pending.length) {
      this.repo.job.check();
      await this.repo.verify();
      check(this.repo.canPush && this.files.canUpload(), "Write access changed. Check permissions.");
      let batch = [];
      for (const {item, hash} of pending.splice(0, 20)) {
        this.progress("Preparing upload " + (result.uploaded + batch.length + 1) + " of " + plan.uploads.length);
        const existing = snapshot.records.get(item.key);
        if (existing) {
          if (existing.hash !== hash) result.issues.push(item.key + " · A teammate uploaded a different version");
          else result.matched++;
          continue;
        }
        let bytes;
        try {
          bytes = await this.files.read(item, hash);
        } catch (e) {
          result.issues.push(item.key + " · " + displayError(e));
          continue;
        }
        this.repo.job.check();
        let sha = known.get(hash);
        if (!sha || await gitHash(bytes) !== sha) {
          sha = await this.repo.upload(bytes);
          known.set(hash, sha);
        }
        batch.push({key:item.key, hash, sha, title:plan.titles.get(item.key),
          subfolders:filing.folders.get(item.key)});
      }
      for (let attempt = 0; batch.length; attempt++) {
        check(this.files.canUpload(), "Group file editing permission changed.");
        this.progress("Saving " + batch.length + " attachment(s) to GitHub");
        try {
          snapshot = await this.repo.publish(snapshot,batch,filing.version,guard);
          result.uploaded += batch.length;
          break;
        } catch (e) {
          if (attempt >= 2 || !(e instanceof GitHubError) || ![409, 422].includes(e.status)) throw e;
          const fresh = await this.repo.snapshot();
          if (fresh.head === snapshot.head) throw e;
          // Rebase additions only. Never force an update or choose a conflict winner.
          snapshot = fresh;
          batch = batch.filter(change => {
            const remote = fresh.records.get(change.key);
            if (!remote) return true;
            if (remote.hash === change.hash && remote.sha === change.sha) result.matched++;
            else result.issues.push(change.key + " · Concurrent change. Neither version was overwritten");
            return false;
          });
        }
      }
    }
    // Read each migrated PDF back from GitHub. All originals stay intact,
    // including when a migration is interrupted or a remote copy is corrupt.
    for (const [id,hash] of recovered) {
      const record = snapshot.records.get(id);
      if (!record) continue;
      this.progress("Verifying transfer from Zotero Storage " + (result.verified+1) + " of " + recovered.size);
      this.repo.job.check();
      try {
        check(record.hash === hash,"Transferred PDF changed. Verify files before continuing.");
        await this.repo.download(record);
        result.verified++;
      } catch (e) {
        this.repo.job.check();
        if (e instanceof GitHubError) throw e;
        result.issues.push(id + " · " + displayError(e));
      }
    }
    return result;
  }
}
