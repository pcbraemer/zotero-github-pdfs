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
  const groups = Zotero.Groups.getAll().filter(group => !group.archived);
  const addGroup = (text, id) => {
    const option = html("option");
    option.value = id;
    option.textContent = text;
    $("group").appendChild(option);
  };
  addGroup(groups.length ? "Select your shared library…" : "Sync Zotero to load your groups", "");
  for (const group of groups) addGroup(group.name + " (" + group.id + ")", group.id);

  let editing = "", hideTimer, previous, picking = false;
  const mode = () => editing || $("method").value;
  function hideKey() {
    clearTimeout(hideTimer);
    $("key").hidden = true;
    $("key").value = "";
    $("show").textContent = "Show team key";
  }
  function edit(value) {
    hideKey();
    editing = value;
    $("secret").value = "";
    app.result = null;
    app.update(value ? "Check access before saving the change." : "Choose how to connect to GitHub.");
    if (value !== "app") $("secret").focus();
  }
  function action(id, handler) {
    $(id).addEventListener("click", async () => {
      try { await handler(); }
      catch (e) { if (!app.status.startsWith("Stopped")) app.update(displayError(e), true); }
    });
  }
  function describeLayout() {
    $("layoutHelp").textContent = $("layout").value === "collections" ?
      "A PDF appears in each of its collections and uploads once. Unfiled PDFs go in the storage folder." :
      "All PDFs go directly in the storage folder. Zotero keeps your collections.";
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
    app.update("Select a folder or enter a new path.");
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
  action("rotate", () => edit("rotate"));
  action("rekey", () => edit("rekey"));
  action("show", async () => {
    if (!$("key").hidden) return hideKey();
    const key = await app.showTeamKey();
    if (!root.isConnected || $("manage").hidden || $("team").hidden) return;
    $("key").value = key;
    $("key").hidden = false;
    $("show").textContent = "Hide team key";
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
  action("sync", () => app.sync());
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
    const button = html("button");
    button.textContent = key;
    button.title = "Show attachment in Zotero";
    button.addEventListener("click", async () => {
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
    $("selectReady").textContent = count === boxes.length ? "Clear selection" : "Select eligible";
    $("replace").disabled = !count || !!app.job;
    $("replace").textContent = count ? "Replace " + count + (count===1 ? " PDF…" : " PDFs…") : "Replace selected…";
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
    app.update(app.config ? "Review closed." : "Preview the transfer before enabling sync.");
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
      "This check stays on your computer. Connect a repository to check cloud copies and verify GitHub files." :
      finished ? "Use the new keys to check replacements. Close and review again to select more PDFs." :
      "Only verified copies can be selected. Click an attachment key to find the PDF in Zotero.";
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
    const appMode = method === "app";
    const joining = method === "join";
    const admin = method === "create" || method === "rotate" || method === "rekey";
    $("options").hidden = !!editing;
    $("repoField").hidden = !!editing || joining;
    $("readOption").hidden = !!editing;
    $("folderField").hidden = joining || !!editing;
    $("folder").placeholder = $("group").value ? defaultFolder(Number($("group").value)) : "Use the group’s default folder";
    $("appField").hidden = !appMode || !!editing;
    $("secretField").hidden = appMode;
    $("secretLabel").textContent = joining ? "Team key" : admin ? "Fine-grained token for this repository" : "Personal access token";
    $("secret").placeholder = joining ? "zpdf1_…" : admin ? "github_pat_…" : "Paste your personal token";
    $("generate").hidden = joining;
    $("help").textContent = ({
      join:"Run Zotero sync first. Your group admin supplies the key privately. No GitHub account is needed to join.",
      create:"Group admins only. Limit the token to this one private repository with Contents read and write. Zotero will sync one encrypted group note. Share the team key separately.",
      personal:"This token stays on this device. Choose only the PDF repository with Contents access. Classic tokens can grant much broader access.",
      rotate:"Use a new fine-grained token for this repository. Members keep their team key. Revoke the old token in GitHub.",
      rekey:"Use a new fine-grained token. Everyone will need the new team key. Revoke the old token in GitHub and share the new key privately.",
      app:"Use your team’s GitHub App client ID and sign in with your own GitHub account."
    })[method];
    $("sign").textContent = appMode ? "Sign in and preview" : joining ? "Unlock and preview" : "Check access and preview";
    $("sign").disabled = !groups.length;
    for (const name of ["repo","client","group","method","readOnly","secret","generate","folder","browse","choose","directories","newFolder","layout"]) $(name).disabled = !!app.job;
  }
  function render() {
    const cfg = app.previewed?.config || app.config;
    const pending = !!app.previewed, sharing = !!app.previewed?.sharing, busy = !!app.job;
    const r = app.result;
    const reviewing = !!app.review;
    const manage = !!app.config && !busy && !editing && !pending && !reviewing;
    const setup = (!cfg || !!editing) && !pending && !app.code && !reviewing;
    $("setup").hidden = !setup;
    $("destination").hidden = !cfg;
    if (cfg) {
      const group = groups.find(g => g.id === cfg.group);
      $("name").textContent = group?.name || "Group " + cfg.group;
      $("target").textContent = cfg.repo + "  ·  " + cfg.branch;
      $("path").textContent = storageFolder(cfg.group,cfg.folder) + "/  ·  " +
        (cfg.mirror ? "Zotero collections" : "One folder");
      const label = cfg.method === "team" ? "Shared token" : cfg.method === "personal" ? "Personal token" : "GitHub App";
      $("mode").textContent = label + "  ·  " + (cfg.readOnly || !group?.filesEditable ? "Download only" : "Upload and download") +
        (cfg.paused ? "  ·  Auto-sync paused" : "");
      $("team").hidden = cfg.method !== "team" || !group?.isAdmin || !group.editable;
      $("note").hidden = cfg.method !== "team";
      if (cfg.method === "team") {
        const note = group && Zotero.Items.getByLibraryAndKey(group.libraryID,cfg.note);
        $("note").textContent = sharing ? "One encrypted Zotero group note will be saved." :
          !note || note.deleted ? "Shared note unavailable. Run Zotero sync." :
          note.synced ? "Zotero marks the shared note synced." : "Shared note saved locally. Run Zotero sync.";
      }
      $("renew").textContent = cfg.method === "team" ? "Enter team key" :
        cfg.method === "personal" ? "Replace token" : "Sign in again";
    }
    $("status").textContent = app.status;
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
    $("changeFolder").hidden = busy || picking || !(choices || (manage && (cfg.method !== "team" || !$("team").hidden)));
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
    $("accessWarning").hidden = !sharing || picking || app.previewed.mode === "folder";
    $("enable").textContent = reorganize ? (moves ? "Move PDFs and save" : "Save layout") :
      app.previewed?.mode === "folder" ? "Save folder" :
      sharing ? "Save shared settings" : app.config ? "Apply change" : "Enable sync";
    $("enable").hidden = !pending || busy || picking;
    $("back").hidden = (!editing && !pending) || busy;
    $("stop").hidden = !busy;
    for (const name of ["manage","sync","audit","pause"]) $(name).hidden = !manage;
    if (!manage || $("team").hidden) hideKey();
    $("pause").textContent = cfg?.paused ? "Resume auto-sync" : "Pause auto-sync";
    $("summary").hidden = !r || picking;
    if (r && previous !== r) {
      const planned = r.preview || r.audit;
      const paths = r.exampleFolders || [];
      $("filing").hidden = !cfg?.mirror || !r.preview || !paths.length;
      $("filing").textContent = paths.length ? (paths[0] ? "Filed under  ·  " +
        paths.slice(0,3).join("  ·  ") + (paths.length > 3 ? "  ·  +" + (paths.length-3) + " more" : "") :
        "Unfiled  ·  In the storage folder") : "";
      $("example").hidden = !r.example || !r.preview;
      $("example").textContent = r.example ? "Example filename  ·  " + r.example : "";
      $("counts").textContent = (planned ?
        r.uploads + " to upload  ·  " + r.downloads + " to download" :
        r.uploaded + " uploaded  ·  " + r.downloaded + " downloaded") +
        "  ·  " + r.matched + " matching  ·  " + r.issues.length + (r.issues.length === 1 ? " issue" : " issues");
      $("extra").textContent = [
        r.stale ? "Run Zotero data sync before updating collection folders" : "",
        r.folderCount ? r.folderCount + (r.folderCount === 1 ? " collection folder" : " collection folders") : "",
        r.extraPaths ? r.extraPaths + (r.extraPaths === 1 ? " additional PDF path" : " additional PDF paths") : "",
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
    app.update("Preview the transfer before enabling sync.");
  });
  doc.defaultView.addEventListener("blur", hideKey);
  app.listeners.add(render);
  root.addEventListener("unload", () => {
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
