const PREF = "extensions.github-pdfs.connection";
const REALM = "GitHub PDFs device session";
const ORIGIN = "chrome://zotero";
const vault = {
  async find() {
    return (await Services.logins.searchLoginsAsync({origin: ORIGIN, httpRealm: REALM}))
      .find(entry => entry.username === "session");
  },
  async clear() {
    const current = await this.find();
    if (current) Services.logins.removeLogin(current);
  },
  async entry(config, auth) {
    // Don't persist plaintext if the platform keystore isn't available.
    const encrypted = await Zotero.OSKeyStore.encrypt(JSON.stringify({
      repo: config.id, client: config.client, group: config.group, method: config.method,
      note: config.note, auth: config.method === "team" ? {teamKey:auth.teamKey} : auth
    }));
    const Login = new Components.Constructor("@mozilla.org/login-manager/loginInfo;1",
      Components.interfaces.nsILoginInfo, "init");
    return new Login(ORIGIN, null, REALM, "session", encrypted, "", "");
  },
  async save(config, auth) {
    const entry = await this.entry(config,auth);
    const current = await this.find();
    if (current) Services.logins.modifyLogin(current, entry);
    else await Services.logins.addLoginAsync(entry);
  },
  async decode(login, config) {
    check(login && Zotero.OSKeyStore.isEncrypted(login.password), "Sign in again to continue syncing.");
    const stored = JSON.parse(await Zotero.OSKeyStore.decrypt(login.password));
    check(stored.repo === config.id && stored.group === config.group && stored.client === config.client
      && (stored.method || "app") === (config.method || "app") && stored.note === config.note,
      "This sign-in belongs to a different setup. Sign in again.");
    return stored.auth;
  },
  async load(config) {
    return this.decode(await this.find(), config);
  },
  // Prepare outside the Zotero transaction so the system keychain can prompt.
  // Keep the original encrypted login available until the note has committed.
  async prepareSwitch(personal, access, team, secret) {
    const next = await this.entry(team,secret);
    const prior = await this.find();
    check((await this.decode(prior,personal)).access === access,
      "The saved token changed. Restart Zotero before sharing it.");
    return {
      apply: () => Services.logins.modifyLogin(prior,next),
      undo: () => Services.logins.modifyLogin(next,prior)
    };
  }
};

function groupFor(id) {
  check(Number.isSafeInteger(id) && id > 0, "Select a Zotero group first.");
  check(Zotero.Groups.exists(id), "The selected group is unavailable. Sync Zotero first.");
  const group = Zotero.Groups.get(id);
  check(group?.libraryType === "group" && group.id === id, "Group identity mismatch.");
  check(!group.archived, "The selected group is archived. GitHub sync has stopped.");
  return group;
}
function storedPDF(item, libraryID) {
  return !!libraryID && item?.libraryID === libraryID && item.isAttachment() &&
    item.isStoredFileAttachment() && item.isPDFAttachment();
}
// Collection IDs are local to a profile. Only use the stable collection key
// when two sibling names would otherwise map to the same folder.
function collectionIndex(collections,libraryID,edited = new Set()) {
  const byID = new Map(), labels = new Map(), counts = new Map(), cache = new Map();
  for (const c of collections) {
    check(c.libraryID === libraryID && !byID.has(c.id) && /^[A-Z0-9]{8}$/.test(c.key),
      "Unexpected Zotero collection. Sync Zotero and retry.");
    byID.set(c.id,c);
    if (c.deleted) continue;
    const label = safeTitle(c.name,112,"Untitled collection").replace(/\s+\[([a-z0-9]{8})\]$/i," ($1)");
    const slot = (c.parentID || 0)+"/"+foldPath(label);
    counts.set(slot,(counts.get(slot)||0)+1);
    labels.set(c.id,{label,slot});
  }
  function pathFor(id,visiting = new Set()) {
    if (cache.has(id)) return cache.get(id);
    const c = byID.get(id);
    check(c && !visiting.has(id) && visiting.size < 64, "Incomplete or circular collection hierarchy. Sync Zotero and retry.");
    if (!c.synced) edited.add(id);
    if (c.deleted) return null;
    visiting.add(id);
    const ancestor = c.parentID ? pathFor(c.parentID,visiting) : "";
    if (edited.has(c.parentID)) edited.add(id);
    const {label,slot} = labels.get(id);
    const name = counts.get(slot) > 1 ? label+" ["+c.key+"]" : label;
    const path = ancestor === null ? null : subfolder((ancestor ? ancestor+"/" : "") + name);
    cache.set(id,path);
    return path;
  }
  return ids => {
    const paths = [...new Set(ids.map(id=>pathFor(id)).filter(Boolean))].sort();
    return paths.length ? paths : [""];
  };
}
function paperName(item,libraryID) {
  const parent = item.parentID && Zotero.Items.get(item.parentID);
  let title = parent && parent.libraryID === libraryID && parent.isRegularItem() && parent.getField("title");
  if (title) {
    // Preserve text when a Zotero title contains supported rich text tags.
    title = title.replace(/<\/?(?:i|b|em|strong|sup|sub|span|sc|small|u)(?:\s+[^>]*)?>/gi,"")
      .replace(/&amp;/gi,"&").replace(/&nbsp;/gi," ").trim();
  }
  const label = String(item.getField("title") || "").trim();
  if (!title && label && !/^(?:full text |submitted |accepted )?pdf$/i.test(label)) title = label;
  return title || item.attachmentFilename?.replace(/\.pdf$/i,"") || item.key;
}

class GroupFiles {
  constructor(config, cache) {
    this.config = config;
    this.cache = cache;
    this.libraryID = groupFor(config.group).libraryID;
  }
  group() {
    const group = groupFor(this.config.group);
    check(group.libraryID === this.libraryID, "Group library changed. Restart the sync.");
    return group;
  }
  canUpload() {
    return this.group().filesEditable && !this.config.readOnly;
  }
  title(item) {
    return safeTitle(paperName(item,this.libraryID));
  }
  async filing(items) {
    const folders = new Map();
    if (!this.config.mirror) return {folders};
    const group = this.group();
    await group.waitForDataLoad("collection");
    const collections = Zotero.Collections.getByLibrary(this.libraryID,true,true);
    const edited = new Set();
    const lookup = collectionIndex(collections,this.libraryID,edited);
    const version = Math.max(0,group.libraryVersion || 0);
    const edits = new Set();
    for (const item of items) {
      const owner = item.parentID ? Zotero.Items.get(item.parentID) : item;
      check(owner && owner.libraryID === this.libraryID, "Missing parent paper. Sync Zotero and retry.");
      const ids = owner.getCollections();
      folders.set(item.key,lookup(ids));
      if (!owner.synced || ids.some(id=>edited.has(id))) edits.add(item.key);
    }
    return {folders,version,edits};
  }
  canRetrieve(item) {
    return !!(item.version || item.synced || item.attachmentSyncedHash);
  }
  async retrieve(item,job) {
    const path = this.path(item), version = item.version;
    check(this.canRetrieve(item) && !await IOUtils.exists(path),
      "The attachment changed before retrieval. Run sync again.");
    const {bytes,md5,mtime} = await zoteroPDF(this.config.group,item,job);
    const hash = await digest("SHA-256",bytes);
    job.check();
    check(this.path(item) === path && item.version === version,
      "The Zotero record changed during retrieval. Run sync again.");
    await this.writeNew(item,bytes,hash,{job,md5,mtime});
    return {size:bytes.length,hash};
  }
  async list(key) {
    await this.group().waitForDataLoad("item");
    const items = key ? [Zotero.Items.getByLibraryAndKey(this.libraryID, key)] :
      await Zotero.Items.getAll(this.libraryID, false, false);
    return items.filter(item => storedPDF(item, this.libraryID) && !item.isInTrash());
  }
  path(item) {
    check(storedPDF(item, this.group().libraryID) && !item.isInTrash() &&
      /^[A-Z0-9]{8}$/.test(item.key) && Zotero.Items.getByLibraryAndKey(this.libraryID, item.key)?.id === item.id,
      "Attachment no longer belongs to this group.");
    const path = item.getFilePath();
    const dir = Zotero.Attachments.getStorageDirectory(item).path;
    check(path && PathUtils.parent(path) === dir && /\.pdf$/i.test(path) &&
      PathUtils.filename(dir) === item.key && PathUtils.parent(dir) === Zotero.getStorageDirectory().path,
      "Invalid stored PDF path. Check its filename in Zotero.");
    for (const p of [dir, path]) {
      const file = Zotero.File.pathToFile(p);
      check(!file.exists() || !file.isSymlink(), "Symbolic links are not supported.");
    }
    return path;
  }
  async inspect(item, audit) {
    const path = this.path(item);
    if (!await IOUtils.exists(path)) {
      this.cache.delete(item.key);
      return null;
    }
    const stat = await IOUtils.stat(path);
    check(stat.type === "regular" && stat.size <= MAX_PDF, "Only regular PDFs up to 50 MiB are supported.");
    const stamp = [path, stat.size, stat.lastModified].join("|");
    const cached = this.cache.get(item.key);
    if (!audit && cached?.stamp === stamp) return cached;
    const bytes = await IOUtils.read(path, {maxBytes: MAX_PDF + 1});
    check(stat.size === bytes.length && validPDF(bytes), "Incomplete or invalid PDF. Check the original file.");
    const record = {stamp, size: stat.size, hash: await digest("SHA-256", bytes)};
    this.cache.set(item.key, record);
    return record;
  }
  async read(item, hash) {
    const bytes = await IOUtils.read(this.path(item), {maxBytes: MAX_PDF + 1});
    check(validPDF(bytes) && await digest("SHA-256", bytes) === hash, "File changed during sync. Retry.");
    check(this.canUpload(), "File editing permission changed.");
    return bytes;
  }
  async writeNew(item, bytes, hash, {job, md5, mtime} = {}) {
    const path = this.path(item);
    check(!await IOUtils.exists(path), "A local file appeared. It was left untouched.");
    const dir = PathUtils.parent(path);
    await IOUtils.makeDirectory(dir, {ignoreExisting: true});
    const tmp = PathUtils.join(dir, ".zotero-gh-" + Zotero.Utilities.randomString(16) + ".tmp");
    await IOUtils.write(tmp, bytes, {mode: "create"});
    try {
      check(await digest("SHA-256", await IOUtils.read(tmp)) === hash,
        "Local checksum mismatch. The download was discarded.");
      if (md5) {
        check(await Zotero.Utilities.Internal.md5Async(tmp) === md5,
          "Zotero Storage checksum mismatch. The download was discarded.");
        if (Number.isSafeInteger(mtime) && mtime > 0) await IOUtils.setModificationTime(tmp, mtime);
      }
      job?.check();
      check(this.path(item) === path, "The attachment moved. Retry the sync.");
      await IOUtils.move(tmp, path, {noOverwrite: true});
    } finally {
      await IOUtils.remove(tmp, {ignoreAbsent: true});
    }
    this.cache.delete(item.key);
    await item.getFilePathAsync(); // Refresh Zotero's file-availability cache.
    await Zotero.Notifier.trigger("redraw", "item", [item.id]);
    Zotero.FullText.queueItem(item).catch(() => {});
  }
}

// All hooks are reversible. Never change global sync preferences or set a false
// 'synced' flag in the Zotero database. Leave other files to the native engine.
function intercept(object, method, handler) {
  const prior = object[method];
  check(typeof prior === "function", "This Zotero version has incompatible file sync APIs.");
  let enabled = true;
  function wrapped(...args) {
    const original = () => prior.apply(this, args);
    return enabled ? handler(args, original) : original();
  }
  object[method] = wrapped;
  return () => {
    enabled = false;
    if (object[method] === wrapped) object[method] = prior;
  };
}
function attachHooks(app) {
  const hooks = [];
  const windows = new Map();
  const manages = item => app.config && storedPDF(item, Zotero.Groups.getLibraryIDFromGroupID(app.config.group));
  const setup = {
    add(win) {
      if (!win.ZoteroPane || windows.has(win)) return;
      const remove = intercept(win.ZoteroPane, "viewAttachment", async ([ids], original) => {
        if (app.config) {
          for (const id of [].concat(ids)) {
            const item = await Zotero.Items.getAsync(id);
            if (manages(item) && !await item.getFilePathAsync()) {
              try {
                await app.fetchMissing(item);
              } catch (e) {
                Services.prompt.alert(win, "GitHub PDFs", displayError(e));
                return;
              }
            }
          }
        }
        return original();
      });
      windows.set(win, remove);
    },
    remove(win) {
      windows.get(win)?.();
      windows.delete(win);
    },
    close() {
      for (const remove of windows.values()) remove();
      windows.clear();
      for (const undo of hooks.reverse()) undo();
    }
  };
  try {
    hooks.push(intercept(Zotero.Sync.Storage.Engine.prototype, "queueItem",
      ([item], original) => manages(item) ? Promise.resolve() : original()));
    hooks.push(intercept(Zotero.Sync.Runner, "downloadFile", async ([item], original) => {
      if (!manages(item)) return original();
      if (await item.getFilePathAsync()) return {localChanges: false};
      await app.fetchMissing(item);
      return {localChanges: true};
    }));
    for (const win of Zotero.getMainWindows()) setup.add(win);
    const observer = Zotero.Notifier.registerObserver({
      notify(event, type, ids, extra) {
        if (!app.config) return;
        const libraryID = Zotero.Groups.getLibraryIDFromGroupID(app.config.group);
        if (type !== "item") {
          if (!app.config.mirror) return;
          for (const id of ids) {
            const collectionID = Number(String(id).split("-")[0]);
            let collection;
            try { collection = Zotero.Collections.get(collectionID); } catch {}
            if ((collection?.libraryID ?? extra?.[id]?.libraryID) === libraryID) {
              app.schedule(12000);
              break;
            }
          }
          return;
        }
        if (!["add", "modify"].includes(event)) return;
        for (const id of ids) {
          let item;
          try { item = Zotero.Items.get(id); } catch { continue; }
          if (app.config.method === "team" && item?.libraryID === Zotero.Groups.getLibraryIDFromGroupID(app.config.group)
            && item.key === app.config.note) {
            app.schedule(5000);
            app.update(app.status, app.error);
          }
          if (app.config.mirror && item?.libraryID === libraryID && item.isRegularItem()) app.schedule(12000);
          if (manages(item)) {
            app.cache.delete(item.key);
            app.schedule(12000);
          }
        }
      }
    }, ["item","collection","collection-item"], "github-pdfs");
    hooks.push(() => Zotero.Notifier.unregisterObserver(observer));
    return setup;
  } catch (e) {
    setup.close();
    throw e;
  }
}
