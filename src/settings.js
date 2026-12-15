function confirmReplacement(win,group,count) {
  const prompt = Components.interfaces.nsIPromptService;
  const flags = prompt.BUTTON_POS_0 * prompt.BUTTON_TITLE_IS_STRING +
    prompt.BUTTON_POS_1 * prompt.BUTTON_TITLE_CANCEL + prompt.BUTTON_POS_1_DEFAULT;
  return Services.prompt.confirmEx(win,"Replace selected PDFs?",group+" · "+count+
    (count === 1 ? " PDF" : " PDFs")+
    "\n\nCreate new attachments under the same citations and move the originals to group Trash for everyone. "+
    "The plugin never empties Trash. Zotero may empty it automatically later."+
    "\n\nOld attachment links can break. Sync all desktops first. Unsynced teammate edits cannot be detected.",
    flags,"Replace and move originals to Trash",null,null,null,{}) === 0;
}

function reviewExplanation(row,finished) {
  return {
    local:"No local blockers found.",skip:"No file in Zotero Storage. Keep this attachment.",
    ready:finished ? "Unchanged." : "Eligible · Verified on GitHub",
    blocked:"Blocked · "+row.reasons.join(" "),done:"Replaced · Old key "+row.key+" is in Trash."
  }[row.state];
}

function mountSettings(root, app) {
  if (root.dataset.mounted) return;
  root.dataset.mounted = "true";
  const doc = root.ownerDocument;
  const $ = name => root.querySelector("#ghp-" + name);
  const html = tag => doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
  let groups;
  const addGroup = (text, id) => {
    const option = html("option");
    option.value = id;
    option.textContent = text;
    $("group").appendChild(option);
  };
  function refreshGroups() {
    const selected = $("group").value;
    groups = Zotero.Groups.getAll().filter(group => !group.archived);
    $("group").replaceChildren();
    addGroup(groups.length ? "Select your shared library…" : "Sync Zotero to load your groups", "");
    for (const group of groups) addGroup(group.name + " (" + group.id + ")", group.id);
    if (groups.some(group => String(group.id) === selected)) $("group").value = selected;
    else if (selected && !editing) {
      $("secret").value = "";
      $("folder").value = "";
    }
  }

  let editing = "", hideTimer, previous, picking = false;
  const mode = () => editing || $("method").value;
  function hideKey() {
    clearTimeout(hideTimer);
    $("key").hidden = $("keyHelp").hidden = true;
    $("key").value = "";
    $("show").label = "Show team key";
  }
  function edit(value) {
    hideKey();
    editing = value;
    $("secret").value = "";
    app.result = null;
    app.update("");
    if (value !== "app") $("secret").focus();
  }
  function action(id, handler) {
    $(id).addEventListener("command", async () => {
      try { await handler(); }
      catch (e) { if (!app.status.startsWith("Stopped")) app.update(displayError(e), true); }
    });
  }
  function describeLayout() {
    $("layoutHelp").textContent = $("layout").value === "collections" ?
      "Each PDF uploads once and appears in all its collections. Unfiled PDFs stay at the top level." :
      "All PDFs go in this folder. Zotero keeps your collections.";
  }
  $("layout").addEventListener("change",describeLayout);
  function showFolders() {
    const {config,selection} = app.previewed;
    const list = $("directories");
    list.replaceChildren();
    const add = (value,label) => {
      const option = html("option");
      option.value = value;
      option.textContent = label;
      list.appendChild(option);
    };
    add("",selection.folders.length ? "Choose an existing folder…" : "No existing folders. Type a path below.");
    for (const folder of selection.folders) add(folder,folder);
    const original = defaultFolder(config.group);
    if (!selection.folders.includes(original)) add(original,original + " (default)");
    list.value = [...list.options].some(o => o.value === config.folder) ? config.folder : "";
    $("newFolder").value = config.folder;
    $("layout").value = config.mirror ? "collections" : "flat";
    describeLayout();
    picking = true;
    app.update("");
    $("newFolder").select();
  }
  $("directories").addEventListener("change", () => {
    $("newFolder").value = $("directories").value;
    if (!$("directories").value) $("newFolder").focus();
  });
  $("newFolder").addEventListener("input", () => { $("directories").value = ""; });
  action("choose", async () => {
    if (!$("newFolder").value.trim()) throw new UserError("Enter a folder path or select the default.");
    await app.chooseFolder($("newFolder").value.trim(),$("layout").value === "collections");
    picking = false;
    $("folder").value = app.previewed.config.folder;
    render();
  });
  action("changeFolder", async () => {
    if (!app.previewed) await app.preview({mode:"folder"});
    showFolders();
  });
  async function connect(browse) {
    check(editing || $("group").value, "Select a Zotero group first.");
    if (mode() === "join") check($("secret").value.trim(), "Enter the team key from your group admin.");
    const request = {
      mode:mode(), group:Number($("group").value), repo:$("repo").value.trim(),
      folder:$("folder").value.trim(),
      client:$("client").value.trim(), readOnly:$("readOnly").checked, secret:$("secret").value
    };
    $("secret").value = "";
    await app.preview(request);
    editing = "";
    if (browse) showFolders();
  }
  action("sign", () => connect(false));
  action("browse", () => connect(true));
  action("generate", () => Zotero.launchURL(tokenPage(
    app.config?.repo || $("repo").value.trim(), mode() === "personal" && (app.config?.readOnly ?? $("readOnly").checked))));
  action("renew", () => edit(app.config.method === "team" ? "join" : app.config.method || "app"));
  action("share", () => app.preview({mode:"share"}));
  action("tokenSettings", () => Zotero.launchURL("https://github.com/settings/personal-access-tokens"));
  action("rotate", () => edit("rotate"));
  action("rekey", () => edit("rekey"));
  action("show", async () => {
    if (!$("key").hidden) return hideKey();
    const key = await app.showTeamKey();
    if (!root.isConnected || $("manage").hidden || $("team").hidden) return;
    $("key").value = key;
    $("key").hidden = $("keyHelp").hidden = false;
    $("show").label = "Hide team key";
    $("key").focus();
    $("key").select();
    hideTimer = setTimeout(hideKey, 60000);
  });
  action("open", () => Zotero.launchURL(DEVICE));
  action("stop", () => app.cancel());
  action("back", () => {
    picking = false;
    editing = "";
    $("secret").value = "";
    app.discard();
  });
  action("enable", async () => {
    if (!app.previewed || app.job) return;
    editing = "";
    await app.enable();
  });
  action("sync", () => app.job?.syncing ? app.cancel() : app.sync());
  action("audit", () => app.sync({audit:true}));
  action("pause", () => app.togglePause());
  action("disconnect", () => {
    if (Services.prompt.confirm(doc.defaultView, "Disconnect GitHub PDFs?",
      "Local files, GitHub files and shared settings will remain. Zotero may resume native uploads for the group. Disconnect?")) {
      hideKey();
      $("folder").value = "";
      return app.disconnect();
    }
  });
  function revealAttachment(group,key) {
    const button = doc.createXULElement("button");
    button.setAttribute("label",key);
    button.setAttribute("tooltiptext","Show attachment in Zotero");
    button.addEventListener("command", async () => {
      try {
        const item = Zotero.Items.getByLibraryAndKey(groupFor(group).libraryID,key);
        if (!item) throw new Error();
        await Zotero.Utilities.Internal.showInLibrary(item);
      } catch { app.update("Attachment unavailable. Refresh the list.",true); }
    });
    return button;
  }
  const eligible = () => [...$("reviewRows").querySelectorAll('input[type="checkbox"]')];
  function updateSelection() {
    const boxes = eligible();
    const count = boxes.filter(box=>box.checked).length;
    $("selectReady").hidden = $("replace").hidden = !boxes.length;
    $("selectReady").label = count === boxes.length ? "Clear selection" : "Select eligible";
    $("replace").disabled = !count || !!app.job;
    $("replace").label = count ? "Replace " + count + (count===1 ? " PDF…" : " PDFs…") : "Replace selected…";
  }
  action("checkLocal", () => app.reviewPDFs(Number($("group").value)));
  action("checkRemote", () => app.reviewPDFs());
  action("copyReview", () => {
    const report = app.review;
    if (!report || app.job) return;
    const entries = report.rows.map(row => [row.title.replace(/\s+/g," "),row.newKey || row.key,
      reviewExplanation(row,report.finished)].join(" · "));
    Zotero.Utilities.Internal.copyTextToClipboard([$("reviewTitle").textContent,
      $("reviewCounts").textContent,"",...entries].join("\n"));
    app.update("Copied paper titles, attachment keys and results.");
  });
  action("closeReview", () => {
    app.clearReview();
    app.update(app.config ? "Review closed." : "");
  });
  action("selectReady", () => {
    const boxes = eligible();
    const select = boxes.some(box=>!box.checked);
    for (const box of boxes) box.checked = select;
    if (select) {
      const list = $("reviewRows");
      list.scrollTop += boxes[0].getBoundingClientRect().top - list.getBoundingClientRect().top - 12;
    }
    updateSelection();
  });
  action("replace", async () => {
    const report = app.review;
    const keys = eligible().filter(box=>box.checked).map(box=>box.value);
    if (!report || app.job || !keys.length) return;
    if (confirmReplacement(doc.defaultView,groupFor(report.group).name,keys.length)) {
      await app.replacePDFs(report,keys);
    }
  });
  let shownReview;
  function renderReview(report) {
    $("review").hidden = !report;
    if (report === shownReview) return;
    shownReview = report;
    $("reviewRows").replaceChildren();
    if (!report) return;
    const {rows,group,local,finished} = report;
    const count = type => rows.filter(row=>row.state === type).length;
    $("reviewTitle").textContent = (local ? "Local PDFs · " : "PDF replacements · ") + groupFor(group).name;
    const size = rows.reduce((sum,row)=>sum+(row.size||0),0);
    $("reviewCounts").textContent = [
      rows.length + (rows.length === 1 ? " PDF" : " PDFs"),
      size ? (size < 104858 ? "Under 0.1" : (size/1048576).toFixed(1)) + " MiB on disk" : "",
      local ? count("local")+" passed locally" : finished ? count("done")+" replaced" : count("ready")+" eligible",
      count("blocked")+" blocked",count("skip") ? count("skip")+" without cloud copies" : ""
    ].filter(Boolean).join("  ·  ");
    $("reviewHelp").textContent = local ?
      "Local check only. Connect a repository to verify cloud copies." :
      finished ? "Check the new PDFs using their keys. Run another review to replace more." :
      "Select verified copies. Click a key to find the PDF in Zotero.";
    $("copyReview").hidden = !rows.length;
    const order = finished ? ["done","blocked","ready","skip"] : ["blocked","ready","local","skip"];
    for (const row of [...rows].sort((a,b)=>order.indexOf(a.state)-order.indexOf(b.state) ||
        a.title.localeCompare(b.title))) {
      const area = html("div");
      area.className = "ghp-reviewRow";
      area.setAttribute("role","listitem");
      const choose = row.state === "ready" && !finished;
      const title = html(choose ? "label" : "strong");
      if (choose) {
        const box = html("input");
        box.type = "checkbox";
        box.value = row.key;
        box.addEventListener("change",updateSelection);
        title.appendChild(box);
      }
      title.appendChild(doc.createTextNode(row.title));
      const detail = html("div");
      detail.className = "ghp-detail ghp-"+row.state;
      const explanation = reviewExplanation(row,finished);
      detail.append(revealAttachment(group,row.newKey || row.key),doc.createTextNode(explanation));
      area.append(title,detail);
      $("reviewRows").appendChild(area);
    }
    $("reviewWarning").hidden = local || !(count("done") || (!finished && count("ready")));
    $("reviewWarning").textContent = count("done") ?
      "Sync Zotero and check the new PDFs on another desktop. Only permanent removal of the old attachments from group Trash releases quota. Keep unrelated items." :
      "Each replacement gets a new attachment key. External links to the old PDF can break. Ask everyone to sync and stop editing first.";
    updateSelection();
    $("reviewRows").scrollTop = 0;
    $("status").scrollIntoView({block:"start"});
  }
  function renderFields() {
    const method = mode();
    const needsGroup = !editing && !$("group").value;
    const appMode = method === "app";
    const joining = method === "join";
    const admin = method === "create" || method === "rotate" || method === "rekey";
    $("setupTitle").textContent = !editing ? "Connect a group" :
      joining ? "Enter team key" : appMode ? "Sign in again" :
      method === "rekey" ? "Replace token and key" : "Replace token";
    $("options").hidden = !!editing;
    $("repoField").hidden = !!editing || joining;
    $("readOption").hidden = !!editing;
    $("folderField").hidden = joining || !!editing;
    $("folder").placeholder = $("group").value ? defaultFolder(Number($("group").value)) : "Use the group’s default folder";
    $("appField").hidden = !appMode || !!editing;
    $("secretField").hidden = appMode;
    $("secretLabel").textContent = joining ? "Team key" : admin ? "Fine-grained token" : "Personal token";
    $("secret").placeholder = joining ? "zpdf1_…" : admin ? "github_pat_…" : "Paste your personal token";
    $("generate").hidden = joining;
    $("help").textContent = needsGroup ? (groups.length ?
      "Select your Zotero group first." : "Accept your group invitation, then sync Zotero.") : ({
      join:"Enter the key your group admin sent privately.",
      create:"Admins only. Grant Contents read and write for this repository only. Zotero syncs the encrypted token. Send the team key separately.",
      personal:"Your token stays on this computer. Limit it to this repository with Contents access.",
      rotate:"Members keep their team key. Revoke the old token on GitHub after saving.",
      rekey:"Revoke the old token on GitHub. Send the new team key privately to each member.",
      app:"Enter your team’s client ID and sign in with your GitHub account."
    })[method];
    $("sign").label = appMode ? "Sign in and preview" : joining ? "Unlock and preview" : "Check access and preview";
    for (const name of ["sign","secret","folder","browse"]) $(name).disabled = !!app.job || needsGroup;
    for (const name of ["repo","client","group","method","readOnly","generate","choose","directories","newFolder","layout"]) $(name).disabled = !!app.job;
  }
  // Zotero loads group items lazily. Opening Preferences before visiting
  // the library must not block the rest of the pane on its settings note.
  let noteRequest = 0;
  async function renderNote(group,cfg) {
    const request = ++noteRequest;
    let status;
    try {
      const note = group && await Zotero.Items.getByLibraryAndKeyAsync(group.libraryID,cfg.note);
      status = !note || note.deleted ? "Note missing. Sync Zotero." :
        note.synced ? "Settings synced" : "Sync Zotero to share.";
    } catch {
      status = "Note unavailable. Sync Zotero.";
    }
    if (request === noteRequest && root.isConnected && cfg === app.config) $("note").textContent = status;
  }
  function render() {
    const cfg = app.previewed?.config || app.config;
    const pending = !!app.previewed, sharing = !!app.previewed?.sharing, busy = !!app.job;
    const switching = app.previewed?.mode === "share";
    const r = app.result;
    const reviewing = !!app.review;
    const manage = !!app.config && (!busy || app.job.syncing) && !editing && !pending && !reviewing;
    const setup = (!cfg || !!editing) && !pending && !app.code && !reviewing;
    $("setup").hidden = !setup;
    $("destination").hidden = !cfg || reviewing;
    if (cfg) {
      const group = groups.find(g => g.id === cfg.group);
      $("name").textContent = group?.name || "Group " + cfg.group;
      $("target").textContent = cfg.repo + "  ·  " + cfg.branch;
      $("path").textContent = storageFolder(cfg.group,cfg.folder) + "/  ·  " +
        (cfg.mirror ? "Zotero collections" : "One folder");
      const label = switching ? "Personal token · Change pending" :
        cfg.method === "team" ? "Shared token" : cfg.method === "personal" ? "Personal token" : "GitHub App";
      $("mode").textContent = label + "  ·  " + (cfg.readOnly || !group?.filesEditable ? "Download only" : "Upload and download");
      const admin = group?.isAdmin && group.editable && !group.archived;
      $("personal").hidden = cfg.method !== "personal" || !admin;
      $("shared").hidden = cfg.method !== "team";
      $("team").hidden = cfg.method !== "team" || !admin;
      if (manage && !busy && cfg.method === "team") void renderNote(group,cfg);
      $("renew").label = cfg.method === "team" ? "Enter team key…" :
        cfg.method === "personal" ? "Replace token…" : "Sign in again…";
    }
    $("status").textContent = r && !picking ? app.status.replace(/\.$/,"") : app.status;
    $("status").classList.toggle("ghp-error", !!app.error);
    $("device").hidden = !app.code;
    $("code").textContent = app.code || "";
    $("session").hidden = !app.sessionOnly;
    $("sign").hidden = !setup || busy;
    $("checkLocal").hidden = !setup || busy || !!editing || !$("group").value;
    renderFields();
    const choices = app.previewed?.selection;
    const moves = app.previewed?.moves;
    $("picker").hidden = !picking || !pending;
    $("choose").hidden = !picking || !pending || busy;
    $("changeFolder").hidden = picking || !((choices && !busy) || (manage && (cfg.method !== "team" || !$("team").hidden)));
    const reorganize = app.previewed?.reorganize;
    $("move").hidden = !reorganize || picking;
    if (reorganize) {
      const action = choices.activeFolder !== cfg.folder ?
        "Move PDFs from " + choices.activeFolder + "/ to " + cfg.folder + "/" :
        cfg.mirror ? "Organize existing PDFs by Zotero collection" : "Gather existing PDFs into one folder";
      $("move").textContent = action + " in one GitHub commit. " +
        (moves === 1 ? "1 PDF changes location." : moves ? moves + " PDFs change location." : "PDF paths stay the same.") +
        " Other files stay in place.";
    }
    $("migration").hidden = !r?.preview || !(r.fromZotero || r.uploads) || picking;
    $("migration").textContent = (r?.fromZotero ? "Missing PDFs will be requested from Zotero Storage. " : "") +
      "Existing Zotero cloud copies stay in place and still use quota.";
    $("switchInfo").hidden = !switching;
    $("accessWarning").hidden = !sharing || switching || picking || app.previewed.mode === "folder";
    $("enable").label = reorganize ? (moves ? "Move PDFs and save" : "Save layout") :
      app.previewed?.mode === "folder" ? "Save folder" :
      sharing ? "Save shared settings" : app.config ? "Apply change" : "Enable sync";
    $("enable").hidden = !pending || busy || picking;
    $("back").hidden = (!editing && !pending) || busy;
    $("stop").hidden = !busy || manage;
    $("actions").hidden = manage || (!busy && reviewing);
    for (const name of ["manage","syncGroup","renew","disconnect"]) $(name).hidden = !manage;
    $("sync").label = app.job?.syncing ? "Cancel" : "Sync now";
    for (const name of ["pause","audit","renew","disconnect","changeFolder","share","show","teamMenu","rotate","rekey","checkRemote"]) {
      $(name).disabled = busy;
    }
    if (busy || !manage || $("team").hidden) hideKey();
    $("pause").checked = !!cfg && !cfg.paused;
    $("summary").hidden = $("counts").hidden = !r || picking;
    $("progress").hidden = !$("status").textContent && $("counts").hidden;
    if (r && previous !== r) {
      const planned = r.preview || r.audit;
      const paths = r.exampleFolders || [];
      $("filing").hidden = !cfg?.mirror || !r.preview || !paths.length;
      $("filing").textContent = paths.length ? (paths[0] ? "Filed under  ·  " +
        paths.slice(0,3).join("  ·  ") + (paths.length > 3 ? "  ·  +" + (paths.length-3) + " more" : "") :
        "Unfiled  ·  In the storage folder") : "";
      $("example").hidden = !r.example || !r.preview;
      $("example").textContent = r.example ? "Filename  ·  " + r.example : "";
      $("example").title = r.example || "";
      $("counts").textContent = [
        planned ? r.uploads && r.uploads + " to upload" : r.uploaded && r.uploaded + " uploaded",
        planned ? r.downloads && r.downloads + " to download" : r.downloaded && r.downloaded + " downloaded",
        r.matched && r.matched + " matching",
        r.issues.length && r.issues.length + (r.issues.length === 1 ? " issue" : " issues")
      ].filter(Boolean).join(" · ") || "No changes";
      $("extra").textContent = [
        r.stale ? "Run Zotero data sync before updating collection folders" : "",
        planned && r.folderCount ? r.folderCount + (r.folderCount === 1 ? " collection folder" : " collection folders") : "",
        planned && r.extraPaths ? r.extraPaths + (r.extraPaths === 1 ? " additional PDF path" : " additional PDF paths") : "",
        r.refiled && !reorganize ? r.refiled + (planned ? " to refile" : " refiled") : "",
        planned && r.bytes ? (r.bytes < 104858 ? "Under 0.1" : (r.bytes / 1048576).toFixed(1)) + " MiB of local PDFs to share" : "",
        planned && r.fromZotero ? r.fromZotero + " to check in Zotero Storage" : "",
        r.recovered ? r.recovered + " retrieved from Zotero Storage" : "",
        r.verified ? r.verified + (r.verified === 1 ? " transfer verified on GitHub" : " transfers verified on GitHub") : "",
        r.renamed ? r.renamed + (planned ? " to rename with titles" : " renamed with titles") : "",
        r.waiting ? r.waiting + " remote files without a matching Zotero record here" : ""
      ].filter(Boolean).join("  ·  ");
      $("issues").replaceChildren();
      for (const issue of r.issues) {
        const row = html("div");
        const key = issue.slice(0,8);
        row.append(revealAttachment(cfg.group,key),doc.createTextNode(issue.slice(8)));
        $("issues").appendChild(row);
      }
    }
    renderReview(busy ? null : app.review);
    previous = r;
  }
  $("group").addEventListener("change", () => { $("folder").value = ""; });
  for (const id of ["method","group"]) $(id).addEventListener("change", () => {
    $("secret").value = "";
    app.update("");
  });
  doc.defaultView.addEventListener("blur", hideKey);
  refreshGroups();
  const groupObserver = Zotero.Notifier.registerObserver({
    notify() {
      refreshGroups();
      render();
    }
  }, ["group"], "github-pdfs-settings");
  app.listeners.add(render);
  root.addEventListener("unload", () => {
    Zotero.Notifier.unregisterObserver(groupObserver);
    hideKey();
    $("secret").value = "";
    doc.defaultView.removeEventListener("blur", hideKey);
    app.listeners.delete(render);
    if (!app.listeners.size) {
      app.clearReview();
      if (app.job?.previewing) app.cancel();
      else if (!app.job && app.previewed) app.discard();
    }
  }, {once:true});
  render();
}
