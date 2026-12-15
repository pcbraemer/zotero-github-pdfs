// This allowlist is also the boundary between visible preferences and secrets.
function connectionSettings(input) {
  const clean = validateSetup(input);
  const {id, branch, note, revision, fingerprint} = input;
  check(Number.isSafeInteger(id) && id > 0 && typeof branch === "string" && branch, "Incomplete setup.");
  if (clean.method === "team") {
    check(/^[A-Z0-9]{8}$/.test(note) && Number.isSafeInteger(revision) && revision > 0 &&
      /^[a-f0-9]{64}$/.test(fingerprint), "Incomplete shared settings.");
    Object.assign(clean, {note, revision, fingerprint});
  }
  return {...clean, id, branch, readOnly:!!input.readOnly, paused:!!input.paused};
}
class Connection {
  constructor(store = vault, transport = send, sleep = pause) {
    this.store = store;
    this.transport = transport;
    this.sleep = sleep;
    this.listeners = new Set();
    this.cache = new Map();
    this.status = "";
    this.resumeAt = 0;
    this.nextWrite = 0;
    this.readSettings();
  }
  readSettings() {
    try {
      const value = Services.prefs.getStringPref(PREF, "");
      if (!value) return;
      const saved = JSON.parse(value);
      this.config = connectionSettings(saved);
      this.status = saved.paused ? "Automatic sync is paused." : "Ready to check for new PDFs.";
    } catch {
      this.status = "Cannot read the saved configuration. Set up the group again.";
    }
  }
  writeSettings(config = this.config) {
    Services.prefs.setStringPref(PREF, JSON.stringify(connectionSettings(config)));
  }
  update(status, error = false) {
    this.status = status;
    this.error = error;
    for (const listener of this.listeners) {
      try { listener(); } catch { this.listeners.delete(listener); }
    }
  }
  async exclusive(kind, action, {syncing = false} = {}) {
    check(!this.job && !this.closed, "Another sync is running. Please retry when it finishes.");
    if (Date.now() < this.resumeAt) {
      this.update("GitHub rate limit. Retry after " + new Date(this.resumeAt).toLocaleTimeString() + ".", true);
      throw new UserError(this.status);
    }
    const job = {
      kind, syncing, nextWrite: this.nextWrite,
      check() { check(!this.cancelled, "Operation cancelled."); }
    };
    this.job = job;
    try {
      this.update(kind);
      return await action(job);
    } catch (e) {
      this.update(job.cancelled ? "Stopped. Completed transfers have been kept." : displayError(e), !job.cancelled);
      throw e;
    } finally {
      this.resumeAt = job.resumeAt || 0;
      this.nextWrite = job.nextWrite || 0;
      this.job = null;
      this.code = "";
      this.update(this.status, this.error);
    }
  }
  cancel() {
    if (!this.job) return;
    this.job.cancelled = true;
    this.job.controller?.abort();
    this.update("Stopping…");
  }
  async remember(config, auth) {
    this.auth = auth;
    this.sessionOnly = false;
    try {
      await this.store.save(config, auth);
    } catch {
      // The OS keyring may be unavailable, especially on Linux.
      this.sessionOnly = true;
      // Do not silently resume an older credential on the next launch.
      try { await this.store.clear(); } catch {}
    }
  }
  engine(config, auth, job, save) {
    const repo = new Repository(config, auth, job, save, this.transport, this.sleep);
    const files = new GroupFiles(config, this.cache);
    return new PaperSync(repo, files, text => this.update(text));
  }
  async localSecret() {
    if (!this.auth) {
      try { this.auth = await this.store.load(this.config); }
      catch { throw new UserError(this.config.method === "team" ?
        "Enter the team key again to unlock this group." : "Unlock your saved credential or sign in again."); }
    }
    return this.auth;
  }
  async showTeamKey() {
    check(this.config?.method === "team" && !this.job, "No shared connection is available.");
    adminGroup(this.config.group);
    const {teamKey} = await this.localSecret();
    await loadTeam(this.config.group,teamKey,this.config);
    return teamKey;
  }
  async preview(input) {
    return this.exclusive("Checking access…", async job => {
      job.previewing = true;
      const mode = input.mode;
      const group = this.config?.group ?? input.group;
      const rotating = mode === "rotate" || mode === "rekey";
      const changingFolder = mode === "folder";
      const switching = mode === "share";
      if (switching) {
        check(this.config?.method === "personal" && !this.previewed,
          "Start with an active personal token connection.");
        adminGroup(group);
        check(!await teamRecord(group,true), "This group already has shared settings. Ask the administrator for the team key.");
        job.check();
      }
      check(!changingFolder || this.config, "Set up the group first.");
      const sharing = switching || mode === "create" || rotating || (changingFolder && this.config.method === "team");
      const method = sharing || mode === "join" ? "team" : changingFolder ? this.config.method || "app" : mode;
      check(["personal","create","share","join","rotate","rekey","app","folder"].includes(mode), "Choose a sign-in method.");
      check(switching || !this.config || (this.config.method || "app") === method,
        "Disconnect before changing how you sign in.");
      groupFor(group);
      this.previewed = null;
      this.clearReview();
      this.result = null;
      this.cache.clear();
      let config, auth, teamKey, previous, sealed;
      if (changingFolder) {
        config = {...this.config};
        auth = await this.localSecret();
        if (sharing) {
          adminGroup(group);
          teamKey = auth.teamKey;
          const old = await loadTeam(group,teamKey,this.config,job);
          previous = old.sealed;
          config = {...old.config, revision:old.config.revision+1};
          auth = old.auth;
        }
      } else if (mode === "join") {
        teamKey = input.secret.trim();
        ({config, auth, sealed} = await loadTeam(group,teamKey,this.config,job));
      } else {
        config = this.config ? {...this.config} : validateSetup({...input, group, method});
        if (method === "app") {
          auth = await signIn(config.client, code => {
            this.code = code;
            this.update("Enter this code on GitHub and approve your team’s app.");
          }, job, this.transport, this.sleep);
          this.code = "";
        } else {
          if (switching) {
            // Only reuse the active connection. The form never sees the PAT.
            const saved = await this.localSecret();
            check(saved?.access?.startsWith("github_pat_"),
              "Use Replace token to save a fine-grained token for this repository. Classic tokens cannot be shared.");
            auth = personalAuth(saved.access,true);
            config.method = "team";
          } else {
            auth = personalAuth(input.secret,sharing);
          }
          if (sharing) {
            adminGroup(group);
            if (rotating) {
              check(this.config, "Join the group before replacing its token.");
              teamKey = (await this.localSecret()).teamKey;
              const old = await loadTeam(group, teamKey, this.config, job);
              check(old.auth.access !== auth.access, "Create a new token before rotating shared access.");
              previous = old.sealed;
              config.revision = old.config.revision + 1;
              config.folder = old.config.folder;
              config.mirror = old.config.mirror;
              if (mode === "rekey") teamKey = makeTeamKey();
            } else {
              check(switching || (!this.config && !await teamRecord(group,true)),
                "Shared settings already exist. Join with the team key.");
              config.note = Zotero.Utilities.generateObjectKey();
              config.revision = 1;
              teamKey = makeTeamKey();
            }
          }
        }
      }
      config.readOnly = this.config?.readOnly ?? !!input.readOnly;
      config.paused = !!this.config?.paused;
      this.update("Checking the private repository…");
      const engine = this.engine(config, auth, job, async updated => {
        auth = updated;
        if (changingFolder) await this.remember(this.config,updated);
      });
      const selectable = changingFolder || (!this.config && mode !== "join");
      const snapshot = await engine.repo.snapshot({discover:selectable});
      if (selectable && !input.folder && snapshot.activeFolder) config.folder = snapshot.activeFolder;
      if (changingFolder && input.folder !== undefined) config.folder = input.folder;
      if (selectable) {
        config.mirror = input.mirror ?? (snapshot.activeFolder ? snapshot.mirror :
          this.config ? !!config.mirror : true);
      }
      config.folder = storageFolder(group,config.folder);
      checkDestination(snapshot,config.folder);
      // Changing access does not require opening, hashing or moving any PDFs.
      const result = switching ? null : await engine.run({preview:true,snapshot});
      if (sharing) {
        sealed = await sealTeam(config, auth.access, teamKey);
        config.fingerprint = (await openTeam(group,config.note,sealed,teamKey)).config.fingerprint;
      }
      job.check();
      const selection = selectable ? {...snapshot,canPush:engine.repo.canPush} : null;
      const pending = {config:connectionSettings(config), mode, sharing, previous, sealed, selection,
        secret:method === "team" ? {teamKey} : auth};
      if (switching) pending.personal = JSON.stringify(connectionSettings(this.config));
      this.validateFolder(pending,result);
      this.previewed = pending;
      this.result = result && {...result, preview:true};
      this.update(switching ? "" : "Access checked. Nothing uploaded.");
    });
  }
  validateFolder(pending,result) {
    const {selection,config} = pending;
    if (!selection) return;
    checkDestination(selection,config.folder);
    pending.reorganize = layoutChanged(selection,config);
    pending.moves = pending.reorganize ? result.moves || 0 : 0;
    pending.targets = result.targets;
    if (pending.reorganize) {
      check(!result.stale,"Run Zotero data sync before updating collection folders.");
      check(selection.canPush && !config.readOnly && groupFor(config.group).filesEditable,
        "Moving files requires upload access. Select the existing folder or enable uploads.");
    }
  }
  async chooseFolder(input,mirror) {
    await this.exclusive("Checking folder…", async job => {
      job.previewing = true;
      const pending = this.previewed;
      check(pending?.selection,"Preview the repository before choosing a folder.");
      const config = {...pending.config,folder:storageFolder(pending.config.group,input),
        mirror:mirror ?? !!pending.config.mirror};
      const next = {...pending,config};
      // Recalculate the preview from the same Git tree and local records.
      const engine = this.engine(config,null,job);
      engine.repo.canPush = pending.selection.canPush;
      const result = await engine.run({preview:true,snapshot:pending.selection});
      this.validateFolder(next,result);
      if (pending.sharing) {
        adminGroup(config.group);
        const key = pending.secret.teamKey;
        const {auth} = await openTeam(config.group,config.note,pending.sealed,key);
        next.sealed = await sealTeam(config,auth.access,key);
        config.fingerprint = (await openTeam(config.group,config.note,next.sealed,key)).config.fingerprint;
      }
      job.check();
      this.previewed = next;
      this.result = {...result,preview:true};
      this.update("Review the folder layout before saving.");
    });
  }
  discard() {
    this.previewed = null;
    this.result = null;
    this.update("Changes cancelled. No files transferred.");
  }
  async saveSwitch(config, secret, sealed, access, job) {
    const personal = this.config;
    const original = Services.prefs.getStringPref(PREF,"");
    const expected = this.previewed?.personal;
    const checkCurrent = () => {
      job.check();
      check(personal?.method === "personal" && this.config === personal &&
        this.auth?.access === access && this.previewed?.config === config &&
        JSON.stringify(connectionSettings(personal)) === expected &&
        original && JSON.stringify(connectionSettings(JSON.parse(original))) === expected &&
        Services.prefs.getStringPref(PREF,"") === original,
        "The personal connection changed. Go back and check the settings again.");
      check(!Zotero.Sync.Runner.syncInProgress,"Wait for Zotero’s current sync to finish and retry.");
    };
    checkCurrent();
    // A session-only connection stays session-only. For a saved PAT, never
    // fall back to clearing the existing login when the keyring is locked.
    let change;
    if (!this.sessionOnly) {
      try { change = await this.store.prepareSwitch(personal,access,config,secret); }
      catch (e) {
        if (e instanceof UserError) throw e;
        throw new UserError("Could not save the team key. Unlock the system keychain and try again.");
      }
    }
    checkCurrent();
    let applied = false, wrote = false;
    const hadTag = Zotero.Tags.getID(TEAM_TAG);
    try {
      await putTeam(config,sealed,undefined,job,() => {
        checkCurrent();
        change?.apply();
        applied = true;
        this.writeSettings(config);
        wrote = true;
      });
    } catch (e) {
      try {
        if (applied) change?.undo();
      } finally {
        if (wrote) Services.prefs.setStringPref(PREF,original);
        // Zotero 10 caches a newly allocated tag ID even if the transaction
        // rolled back. Reload it before a retry can reference that missing ID.
        if (!hadTag && Zotero.Tags.getID(TEAM_TAG)) await Zotero.Tags.init();
      }
      throw e;
    }
    this.config = config;
    this.auth = secret;
  }
  async enable() {
    const changing = !!this.config;
    await this.exclusive("Saving settings…", async job => {
      check(this.previewed, "Preview the connection first.");
      const {mode, config, secret, sealed, previous, sharing, selection, reorganize, targets} = this.previewed;
      if (sharing) adminGroup(config.group);
      let auth = secret;
      if (config.method === "team") {
        const opened = sharing ? await openTeam(config.group,config.note,sealed,secret.teamKey) :
          await loadTeam(config.group,secret.teamKey,config,job);
        check(sharing || opened.sealed === sealed,
          "The team settings changed during preview. Go back and preview again.");
        auth = opened.auth;
      }
      const engine = this.engine(config, auth, job, a => { this.previewed.secret = a; });
      // A teammate may have populated or moved the folder since preview.
      const current = await engine.repo.snapshot({discover:!!reorganize});
      job.check();
      check(!Zotero.Sync.Runner.syncInProgress, "Wait for Zotero’s current sync to finish and retry.");
      if (reorganize) {
        this.update("Updating folders within GitHub…");
        // Check before moving in addition to the transactional note check at save time.
        if (sharing) {
          const record = await teamRecord(config.group,true);
          check(previous ? record?.sealed === previous && record.note.key === config.note : !record,
            "The shared settings changed. Sync Zotero and preview again.");
        }
        if (layoutChanged(current,config)) {
          check(current.head === selection.head && current.activeFolder === selection.activeFolder,
            "The repository changed. Go back and preview the move again.");
          const {titles,filing} = await engine.scan(current);
          await engine.repo.relocate(current,titles,() => {
            if (sharing) adminGroup(config.group);
            check(engine.files.canUpload(),"The group’s file permission changed.");
            check(!Zotero.Sync.Runner.syncInProgress,"Sync is running. Preview the folder layout again.");
          },filing,targets);
        } else {
          // A retry can adopt an already completed commit only if its paths
          // and PDF contents still exactly match the user's preview.
          check(current.mirror === !!config.mirror && current.activeFolder === config.folder &&
            containsTargets(current.records,targets) &&
            [...selection.records].every(([id,r])=>current.records.get(id)?.sha === r.sha),
            "GitHub changed since the preview. Check the folder and try again.");
        }
      }
      if (mode === "share") {
        await this.saveSwitch(config,secret,sealed,auth.access,job);
      } else {
        if (sharing) await putTeam(config,sealed,previous,job);
        this.config = config;
        this.writeSettings();
        await this.remember(config, config.method === "team" ? secret : engine.repo.auth);
      }
      this.previewed = null;
      this.result = null;
      this.update(sharing ? "Shared settings saved locally." :
        "Connection saved.");
      this.schedule(changing ? 15000 : 600000);
    });
    if (!changing) await this.sync();
  }
  async activeEngine(job) {
    check(this.config, "Set up a group first.");
    check(!this.previewed, "Finish or cancel the pending settings change first.");
    groupFor(this.config.group);
    let auth = await this.localSecret();
    if (this.config.method === "team") {
      const opened = await loadTeam(this.config.group,auth.teamKey,this.config,job);
      auth = opened.auth;
      if (opened.config.revision > this.config.revision) {
        this.config.revision = opened.config.revision;
        this.config.fingerprint = opened.config.fingerprint;
        this.config.folder = opened.config.folder;
        this.config.mirror = opened.config.mirror;
        this.writeSettings();
      }
    }
    return this.engine(this.config, auth, job, updated => this.remember(this.config, updated));
  }
  async reviewPDFs(group) {
    return this.exclusive("Checking PDF attachments…", async job => {
      job.previewing = true;
      check(!this.previewed,"Finish or cancel setup first.");
      this.clearReview();
      this.result = null;
      const engine = this.config && await this.activeEngine(job);
      const files = engine ? engine.files : new GroupFiles({group},new Map());
      const reviewer = new ReplacementReview(files,job,text=>this.update(text),engine?.repo);
      const {rows,group:id,version,local} = await reviewer.review();
      this.review = {rows,group:id,version,local};
      this.update(local ? "Local review complete. No files transferred." :
        "Review complete. No attachments changed.");
      return this.review;
    });
  }
  async replacePDFs(report,keys) {
    return this.exclusive("Rechecking the selected PDFs…",async job => {
      check(report && report === this.review && this.config?.group === report.group,
        "Review this group before replacing any attachments.");
      const engine = await this.activeEngine(job);
      const reviewer = new ReplacementReview(engine.files,job,text=>this.update(text),engine.repo);
      await reviewer.replace(report,keys);
      const done = report.rows.filter(row=>row.state === "done").length;
      this.update(done + " of " + keys.length + " selected PDFs replaced. " +
        (done ? "Sync Zotero and test the new PDFs on another desktop." : "Check the reasons below."),done !== keys.length);
      return report;
    });
  }
  clearReview() {
    this.review = null;
  }
  async sync(options = {}) {
    return this.exclusive(options.audit ? "Verifying files…" : "Checking GitHub…", async job => {
      if (!options.key) this.result = null;
      const engine = await this.activeEngine(job);
      const result = await engine.run(options);
      job.check();
      if (options.key) {
        check(!result.issues.length && result.downloaded + result.matched + result.recovered,
          result.issues[0] || "This PDF has not been uploaded yet. Ask the contributor to sync.");
        this.update("PDF available offline.");
      } else {
        this.result = {...result, audit: options.audit};
        const action = options.audit ? "Verified at " : "Synced at ";
        this.update(result.stale ? "Collection changes are waiting for Zotero data sync." :
          action + new Date().toLocaleTimeString(), result.stale || !!result.issues.length);
      }
      return result;
    }, {syncing:true});
  }
  async fetchMissing(item) {
    if (await item.getFilePathAsync()) return;
    if (this.job) throw new UserError("Sync in progress. Try opening the PDF again when it finishes.");
    await this.sync({key: item.key});
    check(await item.getFilePathAsync(), "PDF unavailable. Check GitHub PDFs in Settings.");
  }
  schedule(ms) {
    clearTimeout(this.timer);
    if (!this.config || this.config.paused || this.closed) return;
    this.timer = setTimeout(async () => {
      this.timer = null;
      const blocked = this.job || this.previewed || this.review || Zotero.Sync.Runner.syncInProgress || !Zotero.getMainWindow();
      if (!blocked && !Zotero.HTTP.browserIsOffline()) await this.sync().catch(() => {});
      if (!this.timer) this.schedule(blocked ? 30000 : 600000);
    }, Math.max(ms, this.resumeAt - Date.now() + 1000));
  }
  togglePause() {
    this.config.paused = !this.config.paused;
    this.writeSettings();
    this.schedule(1000);
    this.update(this.config.paused ? "Automatic sync paused. You can still sync manually." :
      "Automatic sync resumed.");
  }
  async disconnect() {
    check(!this.job, "Stop the current operation before disconnecting.");
    clearTimeout(this.timer);
    this.auth = null;
    this.config = null;
    this.clearReview();
    this.previewed = null;
    this.sessionOnly = false;
    this.cache.clear();
    Services.prefs.clearUserPref(PREF);
    this.result = null;
    this.update("Disconnected. Zotero’s native PDF sync applies again.");
    try { await this.store.clear(); }
    catch { this.update("Disconnected. Could not clear the local sign-in. Revoke access on GitHub.", true); }
  }
  stop() {
    this.closed = true;
    clearTimeout(this.timer);
    this.listeners.clear();
    this.clearReview();
    this.cancel();
    this.previewed = null;
    this.auth = null;
  }
}

let connection, hooks;
function install() {}
function uninstall(_data, reason) {
  if (reason === ADDON_UNINSTALL) {
    if (Services.prefs.prefHasUserValue(PREF)) Services.prefs.clearUserPref(PREF);
    return vault.clear().catch(() => {});
  }
}
async function startup({id}) {
  connection = new Connection();
  hooks = attachHooks(connection);
  Zotero.GitHubPDFs = {mount: element => mountSettings(element, connection)};
  await Zotero.PreferencePanes.register({
    pluginID: id, id: "github-pdfs-settings", label: "GitHub PDFs",
    image: "icon.svg", src: "settings.xhtml", stylesheets: ["settings.css"]
  });
  connection.schedule(18000);
}
function shutdown() {
  connection?.stop();
  hooks?.close();
  delete Zotero.GitHubPDFs;
}
function onMainWindowLoad({window}) { hooks?.add(window); }
function onMainWindowUnload({window}) { hooks?.remove(window); }
