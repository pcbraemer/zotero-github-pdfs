// Replacement is an explicit user action. Normal sync, opening a PDF and
// verification never invoke it. A local review needs no repository or token.
async function groupReferences(libraryID) {
  // Include trashed notes (they can be restored), annotation comments and
  // incoming relations. A mention of the key is enough to err on the safe side.
  // Read only this group's saved text. Never send it to the repository.
  const source = await Zotero.DB.columnQueryAsync(
    "SELECT note FROM itemNotes JOIN items USING(itemID) WHERE libraryID=? " +
    "UNION ALL SELECT comment FROM itemAnnotations JOIN items USING(itemID) WHERE libraryID=? " +
    "UNION ALL SELECT object FROM itemRelations JOIN items USING(itemID) WHERE libraryID=?",
    [libraryID,libraryID,libraryID]);
  const text = source.join("\n").toUpperCase();
  return key => text.includes(key);
}

function checkReader(item) {
  const readers = Zotero.Reader?._readers;
  check(Array.isArray(readers),"Cannot check open readers in this Zotero version.");
  check(!readers.some(reader => reader.itemID === item.id && !reader._isTabClosed),
    "Close this PDF in the Zotero reader.");
}

async function metadataIssues(item,files,mentions) {
  const issues = [];
  const parent = item.parentID && Zotero.Items.get(item.parentID);
  if (!parent || !parent.isRegularItem() || parent.libraryID !== files.libraryID || parent.isInTrash()) {
    issues.push("A standalone PDF needs a parent citation.");
  }
  if (!item.isEditable() || !files.canUpload()) issues.push("File editing or uploads are disabled.");
  if (!item.synced || !item.version || item.hasChanged() ||
      (parent && (!parent.synced || !parent.version || parent.hasChanged()))) {
    issues.push("Sync the paper and attachment in Zotero first.");
  }
  if (item.attachmentSyncState === Zotero.Sync.Storage.Local.SYNC_STATE_IN_CONFLICT) {
    issues.push("Resolve the Zotero file conflict.");
  }
  const count = item.getAnnotations(true,true).length;
  if (count) issues.push(count + (count === 1 ? " Zotero annotation." : " Zotero annotations."));
  if (await item.hasNote()) issues.push("The attachment has a note.");
  if (Object.keys(item.getRelations()).length) issues.push("The attachment has related items.");
  if (mentions(item.key)) issues.push("A group note, comment or relation references this attachment.");
  try { checkReader(item); } catch (e) { issues.push(displayError(e)); }
  return issues;
}

async function checkDirectory(path) {
  const files = await IOUtils.getChildren(PathUtils.parent(path));
  const ignored = [".DS_Store",".zotero-ft-cache",".zotero-ft-unprocessed",
    ".zotero-reader-state",".zotero-pdf-state"];
  check(files.every(p => p === path || ignored.includes(PathUtils.filename(p))),
    "The attachment folder contains additional files.");
}

async function verifyGroupVersion(group,version) {
  check(Number.isSafeInteger(version) && version > 0 && group.libraryVersion === version &&
    !Zotero.Sync.Runner.syncInProgress, "Finish Zotero data sync and review again.");
  check(!await Zotero.Sync.Data.Local.hasObjectsInSyncQueue(group.libraryID),
    "Zotero has pending sync errors. Resolve them and review again.");
  // A local synced flag alone cannot rule out a teammate's new annotations.
  // A request for item versions returns the current library revision.
  const client = await zoteroStorageClient();
  const uri = client.buildRequestURI({libraryType:"group",libraryTypeID:group.id,
    target:"items",format:"versions",includeTrashed:1,since:version});
  check(uri.startsWith("https://api.zotero.org/groups/"+group.id+"/items?"),
    "Replacement requires the standard Zotero server.");
  const response = await Zotero.HTTP.request("GET",uri,{headers:client.getHeaders(),
    successCodes:[200],followRedirects:false,noCache:true,anon:true,timeout:60000});
  check(response.status === 200 && Number(response.getResponseHeader("Last-Modified-Version")) === version &&
    group.libraryVersion === version && !Zotero.Sync.Runner.syncInProgress,
    "The group changed. Run Zotero data sync and review again.");
}

async function cloudCopy(group,item,path) {
  const response = await zoteroFileInfo(group,item.key);
  if (response.status === 404) {
    check(!item.attachmentSyncedHash, "Zotero’s sync record and cloud storage disagree. Sync again.");
    return false;
  }
  check(response.status === 302, "Cannot verify the original in Zotero Storage.");
  const compressed = response.getResponseHeader("Zotero-File-Compressed");
  check(compressed === "No", compressed === "Yes" ? "Zotero stores a ZIP that may include other files." :
    "Cannot check the Zotero Storage file type.");
  const md5 = response.getResponseHeader("Zotero-File-MD5")?.toLowerCase();
  check(/^[0-9a-f]{32}$/.test(md5) && (!item.attachmentSyncedHash || item.attachmentSyncedHash === md5) &&
    await Zotero.Utilities.Internal.md5Async(path) === md5,
    "The local PDF and Zotero Storage checksum do not match.");
  return true;
}

function stopReplacement(row,error) {
  row.state = "blocked";
  row.reasons.push(error instanceof UserError ? error.message :
    "Could not verify this attachment. Check file access and Zotero sync.");
}

function replacementIdentity(item,local,record) {
  return JSON.stringify([item.id,item.parentID,item.version,item.attachmentPath,item.attachmentLinkMode,
    local.hash,local.size,record.sha,record.paths]);
}

class ReplacementReview {
  constructor(files,job,progress,repo) {
    this.files = files;
    this.job = job;
    this.progress = progress;
    this.repo = repo;
  }
  async inspect(item,mentions,snapshot) {
    const {files,job,repo} = this;
    const row = {key:item.key,title:item.attachmentFilename || item.key,state:"blocked",reasons:[]};
    try {
      row.title = paperName(item,files.libraryID);
      row.reasons = await metadataIssues(item,files,mentions);
      const local = await files.inspect(item,true);
      check(local,"PDF unavailable on this computer. Run Sync now first.");
      row.size = local.size;
      const path = files.path(item);
      await checkDirectory(path);
      let embedded;
      try { embedded = await item.hasEmbeddedAnnotations(); } catch {}
      if (embedded === true) row.reasons.push("The PDF contains embedded annotations.");
      else if (embedded !== false) row.reasons.push("Could not check the PDF for embedded annotations.");
      job.check();
      if (row.reasons.length) return row;
      if (!repo) {
        row.state = "local";
        return row;
      }
      let cloud;
      try { cloud = await cloudCopy(files.config.group,item,path); }
      catch (e) {
        if (e instanceof UserError) throw e;
        throw new UserError("Could not verify the file in Zotero Storage.");
      }
      job.check();
      if (!cloud) {
        row.state = "skip";
        return row;
      }
      check(repo.canPush,"GitHub write access is unavailable.");
      const record = snapshot.records.get(item.key);
      check(record,"No GitHub copy. Run Sync now first.");
      check(record.size === local.size && record.hash === local.hash, "The GitHub copy differs from the local PDF.");
      await repo.download(record);
      row.identity = replacementIdentity(item,local,record);
      row.state = "ready";
    } catch (e) {
      job.check();
      stopReplacement(row,e);
    }
    return row;
  }
  async review(selected) {
    const {files,repo,job} = this;
    const version = files.group().libraryVersion;
    const items = await files.list();
    const mentions = await groupReferences(files.libraryID);
    const snapshot = repo && await repo.snapshot();
    const lookup = new Map(items.map(item=>[item.key,item]));
    const targets = selected || items.map(item=>({key:item.key}));
    const rows = [];
    for (const [i,original] of targets.entries()) {
      job.check();
      this.progress("Checking PDF " + (i+1) + " of " + targets.length);
      const item = lookup.get(original.key);
      if (!item) {
        rows.push({...original,state:"blocked",reasons:["The attachment moved or was removed."]});
        continue;
      }
      const row = await this.inspect(item,mentions,snapshot);
      if (selected && row.state === "ready" && (row.identity !== original.identity || row.title !== original.title)) {
        stopReplacement(row,new UserError("The paper or PDF changed after review."));
      }
      rows.push(row);
    }
    const ready = rows.filter(r=>r.state === "ready");
    if (ready.length) {
      try {
        check((snapshot.libraryVersion || 0) <= version,"GitHub has a newer group layout. Sync Zotero first.");
        await verifyGroupVersion(files.group(),version);
      } catch (e) {
        for (const row of ready) stopReplacement(row,e instanceof UserError ? e :
          new UserError("Cannot verify the latest group version. Run Zotero data sync and retry."));
      }
    }
    job.check();
    return {rows,group:files.config.group,version,local:!repo,snapshot};
  }
  guard(version) {
    this.job.check();
    check(this.repo?.canPush && this.files.canUpload(),"Write access changed. Review again.");
    check(this.files.group().libraryVersion === version && !Zotero.Sync.Runner.syncInProgress,
      "The group changed or sync started. Review again.");
  }
  async replace(report,keys) {
    const {files,repo,job} = this;
    check(repo && report && !report.local && !report.finished && report.group === files.config.group,
      "Review the connected group first.");
    const chosen = new Set(keys);
    const selected = report.rows.filter(row=>row.state === "ready" && chosen.has(row.key));
    check(selected.length && selected.length === keys.length, "Select only the reviewed, eligible PDFs.");
    // The selection is single-use, even on cancellation. Never let a newly
    // eligible item join the batch without the user's explicit selection.
    report.finished = true;
    const fresh = await this.review(selected);
    let {snapshot,version} = fresh;
    for (const row of fresh.rows) {
      const current = selected.find(old=>old.key === row.key);
      Object.assign(current,row);
      if (row.state === "ready" && version !== report.version) {
        stopReplacement(current,new UserError("Group data changed after review. Review again."));
      }
    }
    const pending = selected.filter(row=>row.state === "ready");
    for (let offset=0;offset<pending.length;offset+=20) {
      const batch = pending.slice(offset,offset+20);
      const guard = () => this.guard(version);
      try {
        guard();
        const changes = [];
        for (const row of batch) {
          const key = Zotero.Utilities.generateObjectKey();
          check(!snapshot.records.has(key) && !Zotero.Items.getByLibraryAndKey(files.libraryID,key) &&
            !changes.some(change=>change.key === key),"Attachment key already in use. Review again.");
          const source = snapshot.records.get(row.key);
          changes.push({key,sha:source.sha,hash:source.hash,title:source.title || files.title(
            Zotero.Items.getByLibraryAndKey(files.libraryID,row.key)),subfolders:source.subfolders});
        }
        // Only add paths to verified blobs. Never remove the old paths.
        this.progress("Preparing " + batch.length + " replacement PDF(s) on GitHub…");
        snapshot = await repo.publish(snapshot,changes,snapshot.libraryVersion,guard);
        for (const [i,row] of batch.entries()) {
          guard();
          this.progress("Verifying replacement " + (offset+i+1) + " of " + pending.length);
          try {
            const next = snapshot.records.get(changes[i].key);
            const original = snapshot.records.get(row.key);
            check(next && original && next.sha === original.sha && next.hash === original.hash,
              "GitHub did not confirm both attachment paths.");
            const bytes = await repo.download(next);
            await this.replaceOne(row,original,next,bytes,version);
            row.state = "done";
            row.newKey = next.key;
          } catch (e) {
            job.check();
            stopReplacement(row,e);
          }
        }
      } catch (e) {
        for (const row of pending) if (row.state === "ready") stopReplacement(row,e);
        job.check();
        break;
      }
    }
  }
  async replaceOne(row,original,next,bytes,version) {
    const {files} = this;
    const item = Zotero.Items.getByLibraryAndKey(files.libraryID,row.key);
    check(item,"The original attachment disappeared. Review again.");
    const path = files.path(item);
    const guard = () => {
      this.guard(version);
      check(files.path(item) === path && item.isEditable() && item.synced && !item.hasChanged() &&
        !item.getAnnotations(true,true).length,"The attachment changed. Review again.");
      checkReader(item);
    };
    const dir = Zotero.Attachments.getStorageDirectoryByLibraryAndKey(files.libraryID,next.key).path;
    check(PathUtils.parent(dir) === Zotero.getStorageDirectory().path && PathUtils.filename(dir) === next.key,
      "Invalid new storage folder.");
    const file = PathUtils.join(dir,PathUtils.filename(path));
    guard();
    await IOUtils.makeDirectory(dir,{ignoreExisting:false});
    let written = false, saving = false, trashing = false;
    const parent = item.parentItem;
    try {
      await IOUtils.write(file,bytes,{mode:"create"});
      written = true;
      check(await digest("SHA-256",await IOUtils.read(file,{maxBytes:MAX_PDF+1})) === next.hash,
        "New local file failed its checksum.");
      await verifyGroupVersion(files.group(),version);
      const local = await files.inspect(item,true);
      check(local && replacementIdentity(item,local,original) === row.identity,
        "The original PDF changed after review.");
      await checkDirectory(path);
      guard();
      // No network access inside this transaction. Saving the new attachment
      // and moving only its predecessor to Trash must succeed together.
      await Zotero.DB.executeTransaction(async () => {
        const issues = await metadataIssues(item,files,await groupReferences(files.libraryID));
        check(!issues.length,issues.join(" "));
        guard();
        const replacement = await copyAttachment(item,next.key);
        check(replacement.getFilePath() === file,"The new attachment path differs from the verified PDF.");
        saving = true;
        await replacement.save();
        check(replacement.parentID === item.parentID && replacement.getFilePath() === file &&
          !replacement.attachmentSyncedHash && !replacement.version && !replacement.synced,
          "Zotero could not verify the new attachment.");
        guard();
        trashing = true;
        await Zotero.Items.trash([item.id]);
      });
    } catch (e) {
      // Saving a child refreshes the parent's cached attachment list before
      // commit. A rollback removes the new item but leaves that list stale.
      if (saving) {
        try {
          if (trashing) await item.loadPrimaryData(true);
          await parent.reload(["primaryData","childItems"],true);
          parent.clearBestAttachmentState();
          await Zotero.Notifier.trigger("redraw","item",[parent.id,item.id]);
        } catch {
          e = new UserError("Could not refresh the paper after a failed save. Restart Zotero before retrying.");
        }
      }
      // Only remove an unchanged file we just created in a brand-new folder
      // after checking that no attachment owns the key. Never erase an item.
      try {
        const exists = await Zotero.DB.valueQueryAsync(
          "SELECT itemID FROM items WHERE libraryID=? AND key=?",[files.libraryID,next.key]);
        if (!exists && !Zotero.Items.getByLibraryAndKey(files.libraryID,next.key)) {
          if (written && await digest("SHA-256",await IOUtils.read(file,{maxBytes:MAX_PDF+1})) === next.hash) {
            await IOUtils.remove(file);
          }
          if (!(await IOUtils.getChildren(dir)).length) await IOUtils.remove(dir);
        }
      } catch {}
      throw e;
    }
    files.cache.delete(row.key);
    try {
      const created = Zotero.Items.getByLibraryAndKey(files.libraryID,next.key);
      await created.getFilePathAsync();
      Zotero.FullText.queueItem(created).catch(()=>{});
    } catch {}
  }
}

// Match Zotero's own same-library attachment clone, assigning the verified
// destination key before loading or setting fields. Never copy server sync state.
async function copyAttachment(item,key) {
  const copy = new Zotero.Item();
  copy.libraryID = item.libraryID;
  copy.key = key;
  await copy.loadPrimaryData();
  check(!copy.id,"The replacement key is already in use.");
  copy.setType(item.itemTypeID);
  copy.parentID = item.parentID;
  for (const field of item.getUsedFields()) copy.setField(field,item.getField(field));
  copy.attachmentLinkMode = item.attachmentLinkMode;
  copy.attachmentContentType = item.attachmentContentType;
  copy.attachmentCharset = item.attachmentCharset;
  copy.attachmentPath = item.attachmentPath;
  copy.setTags(item.getTags());
  return copy;
}
