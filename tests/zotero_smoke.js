// Runs in a temporary XPI only. This profile must never point to a real library.
function samplePdf(link = false) {
  const links = link ? " /Annots [<< /Type /Annot /Subtype /Link /Rect [45 115 190 135] /A << /S /URI /URI (https://example.com) >> >>]" : "";
  const page = "BT /F1 14 Tf 50 120 Td (Zotero attachment test) Tj ET\n";
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R" + links + " /Resources << /Font << /F1 5 0 R >> >> >>",
    "<< /Length " + page.length + " >>\nstream\n" + page + "endstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let pdf = "%PDF-1.4\n", xref = "xref\n0 6\n0000000000 65535 f \n";
  objs.forEach((s, i) => {
    xref += String(pdf.length).padStart(10,"0") + " 00000 n \n";
    pdf += (i+1) + " 0 obj\n" + s + "\nendobj\n";
  });
  return pdf + xref + "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + pdf.length + "\n%%EOF\n";
}
async function screenshot(win, name) {
  const canvas = win.document.createElementNS("http://www.w3.org/1999/xhtml","canvas");
  const ctx = canvas.getContext("2d");
  if (typeof ctx.drawWindow !== "function") return;
  await pause(120);
  const frame = win.document.getElementById("prefs-outer-container");
  canvas.width = frame.clientWidth;
  canvas.height = frame.clientHeight;
  ctx.drawWindow(win, 0, 0, canvas.width, canvas.height, "white");
  const bytes = Uint8Array.from(atob(canvas.toDataURL().split(",")[1]), c => c.charCodeAt(0));
  await IOUtils.write(TEST_DIR + "/" + name + ".png", bytes);
}
async function until(test, what) {
  for (let i=0; i<130; i++) {
    if (await test()) return;
    await pause(60);
  }
  throw Error(what + " timed out, status " + connection?.status);
}
const startReal = startup;
startup = async function (...args) {
  if (Zotero.DataDirectory.dir !== TEST_DIR + "/data") throw Error("Wrong profile");
  const report = { version: Zotero.version };
  const gh = new FakeGitHub();
  const nativeFetch = fetch;
  fetch = gh.fetch.bind(gh);
  let saved;
  const store = {
    async save(cfg, auth) { saved = auth; },
    async load() { return saved; },
    async clear() { saved = undefined; }
  };
  try {
    let calls = 0;
    const nativeQueue = Zotero.Sync.Storage.Engine.prototype.queueItem;
    Zotero.Sync.Storage.Engine.prototype.queueItem = async () => ++calls;
    await startReal(...args);
    connection.store = store;
    connection.sleep = async () => pause(50);
    const group = new Zotero.Group({groupID: 45678, name: "Synthetic Team", description: "",
      version: 1, editable: true, filesEditable: true});
    group.isAdmin = true;
    await group.saveTx();
    const addCollection = async (name,parent) => {
      const col = new Zotero.Collection({name,libraryID:group.libraryID});
      if (parent) col.parentID=parent.id;
      await col.saveTx();
      return col;
    };
    const topic = await addCollection("Education");
    const nested = await addCollection("Learning methods",topic);
    const reading = await addCollection("Reading queue");
    const book = new Zotero.Item("book");
    book.libraryID = group.libraryID;
    book.setField("title", "The <i>science</i> of learning: an overview");
    book.setCollections([nested.id,reading.id]);
    await book.saveTx();
    const pdf = TEST_DIR + "/paper.pdf";
    await IOUtils.writeUTF8(pdf, samplePdf());
    const addPDF = () => Zotero.Attachments.importFromFile({file: pdf, parentItemID: book.id,
      contentType: "application/pdf"});
    const attachment = await addPDF();
    const highlight = await Zotero.Annotations.saveFromJSON(attachment,{
      key:Zotero.Utilities.generateObjectKey(),type:"highlight",text:"Zotero attachment test",
      comment:"Read this passage",color:"#ffd400",pageLabel:"1",sortIndex:"00000|000000|00066",
      position:{pageIndex:0,rects:[[50,116,194,134]]}
    });
    const checkFiling = () => {
      const memberships=book.getCollections();
      check(memberships.length === 2 && memberships.includes(nested.id) && memberships.includes(reading.id) &&
        nested.parentID === topic.id && attachment.parentID === book.id,"Changed Zotero collections");
      const note=Zotero.Items.getByLibraryAndKey(group.libraryID,highlight.key);
      check(note && note.parentID === attachment.id && note.annotationComment === "Read this passage",
        "Changed annotation");
      const paths = gh.pdfs.filter(e=>e.path.includes("-"+attachment.key+"-"));
      check(paths.length===2 && paths[0].sha===paths[1].sha &&
        paths.some(e=>e.path.includes("/Education/Learning methods/")) &&
        paths.some(e=>e.path.includes("/Reading queue/")),
        "Expected two collection paths for one PDF");
    };
    const path = attachment.getFilePath();
    const queue = item => Zotero.Sync.Storage.Engine.prototype.queueItem(item);
    await queue(attachment);
    check(calls === 1, "Intercepted unconfigured group");
    check(gh.calls.length === 0, "API traffic before sign-in");
    const other = new Zotero.Group({groupID:45679, name:"Another Team", description:"",
      version:1, editable:true,filesEditable:true});
    await other.saveTx();
    const win = Zotero.Utilities.Internal.openPreferences("github-pdfs-settings");
    await until(() => win.document.getElementById("ghp-root")?.dataset.mounted, "UI mount");
    const root = win.document.getElementById("ghp-root");
    const $ = id => root.querySelector("#ghp-" + id);
    // Exercise a smaller viewport than Zotero's usual 800 × 600 minimum.
    const frame = win.document.getElementById("prefs-outer-container");
    frame.style.maxWidth = "771px";
    frame.style.maxHeight = "565px";
    check(!$("setup").hidden && $("group").querySelectorAll("option").length === 3, "UI failed to initialize");
    const selectMode = value => {
      $("method").value = value;
      $("method").dispatchEvent(new win.Event("change"));
    };
    selectMode("join");
    check(!$("group").value && $("secret").disabled && $("sign").disabled && $("browse").disabled &&
      $("checkLocal").hidden && $("help").textContent.includes("Select your Zotero group"),
      "Group selection must precede team key entry");
    $("sign").click();
    check(!connection.job && !connection.error && !gh.calls.length, "Empty selection attempted to connect");
    await screenshot(win,"pick-group");
    $("group").value = String(group.id);
    $("group").dispatchEvent(new win.Event("change"));
    check(!$("secret").disabled && !$("sign").disabled && !$("checkLocal").hidden,
      "Could not join after group selection");
    $("sign").click();
    await until(() => connection.error, "missing team key guidance");
    check(connection.status.includes("Enter the team key") && !gh.calls.length, "Missing key reached the network");
    report.groupSelection = true;
    $("repo").value = gh.repo.full_name;
    const fakeToken = label => "github_pat_" + label.padStart(48, "x");
    selectMode("create");
    gh.directories = ["Literature","Literature/Papers",".github",".github/workflows"];
    $("secret").value = fakeToken("initial");
    $("folder").value = "Literature/Papers";
    await screenshot(win, "setup");
    $("sign").click();
    await until(() => !connection.job,"typed folder preview");
    check(connection.previewed?.config.folder === "Literature/Papers","Typed path ignored");
    // A competing writer used this folder name for a plain file after preview.
    gh.directories = ["Literature"];
    gh.tree.push({path:"Literature/Papers",type:"blob",mode:"100644"});
    gh.advance();
    $("enable").click();
    await until(() => !connection.job, "save after collision");
    check(connection.error && !connection.config && !await teamRecord(group.id,true) &&
      gh.calls.every(c=>c.method==="GET"), "A stale preview saved conflicting settings");
    $("back").click();
    gh.tree.pop();
    gh.directories = ["Literature","Literature/Papers",".github",".github/workflows"];
    gh.advance();
    report.stalePreview = true;
    $("secret").value = fakeToken("initial");
    $("browse").click();
    await until(() => !connection.job, "preview");
    check(!$("picker").hidden && $("enable").hidden && !$("directories").textContent.includes(".github") &&
      $("layout").value === "collections",
      "Folder browser: " + connection.status);
    $("directories").value = "Literature/Papers";
    $("directories").dispatchEvent(new win.Event("change"));
    check($("newFolder").value === "Literature/Papers","Folder list did not select path");
    await screenshot(win,"folders");
    $("choose").click();
    await until(() => !connection.job, "folder choice");
    check(connection.previewed?.config.folder === "Literature/Papers","Folder preview");
    report.browse = true;
    check(connection.previewed && connection.result.uploads === 1, "Preview failed: " + connection.status);
    check(gh.blobs.size === 0 && !connection.config && !$("enable").disabled && !$("enable").hidden, "Preview made changes");
    const controller = new (Zotero.getMainWindow().AbortController)();
    const response = await nativeFetch("data:application/json,%7B%22ok%22%3Atrue%7D", {
      credentials: "omit", cache: "no-store", redirect: "error", signal: controller.signal
    });
    check((await response.json()).ok, "Sandbox fetch unavailable");
    report.nativeFetch = true;
    report.preview = $("counts").textContent;
    check(!$("example").hidden && $("example").textContent.includes("The science of learning an overview"),
      "Missing filename preview");
    check(!$("migration").hidden && $("migration").textContent.includes("still use quota"), "Missing quota notice");
    check($("filing").textContent.includes("Education/Learning methods") &&
      $("filing").textContent.includes("Reading queue"), "Missing collection preview");
    await screenshot(win, "preview");
    check(!$("secret").value && !await teamRecord(group.id,true), "Preview exposed token or created note");
    check(!root.querySelector('input[type="checkbox"]:not(#ghp-readOnly)') && !$("accessWarning").hidden,
      "Preview should have one direct save action and no sharing checkbox");
    const keyStore = Zotero.OSKeyStore;
    const fakeKeyStore = {
      encrypt: async s => "fake:" + btoa(s), decrypt: async s => atob(s.slice(5)),
      isEncrypted: s => s.startsWith("fake:")
    };
    if (TEST_SWITCH) {
      $("back").click();
      selectMode("personal");
      $("secret").value = fakeToken("initial");
      $("sign").click();
      await until(() => !connection.job,"personal setup");
      Zotero.OSKeyStore = fakeKeyStore;
      connection.store = vault;
    }
    $("enable").click();
    await until(() => !connection.job, "first sync");
    check(gh.pdfs.length === 2 && connection.result.uploaded === 1 && connection.config.mirror,
      "Upload failed: " + connection.status);
    check(gh.pdfs[0].path.startsWith("Literature/Papers/Education/Learning methods/The science of learning an overview - Z45678-" + attachment.key + "-"),
      "Unexpected paper name: " + gh.pdfs[0].path);
    report.paperName = true;
    report.upload = $("counts").textContent;
    if (TEST_SWITCH) {
      try {
        const installed = connection.config;
        const before = Services.prefs.getStringPref(PREF);
        const samePAT = async () => (await vault.load(installed)).access === fakeToken("initial");
        check(installed.method === "personal" && !$("personal").hidden && await samePAT(),
          "Missing personal switch option");
        await screenshot(win,"personal");
        const start = gh.calls.length;
        connection.auth = null; // Simulate reopening Zotero with only a saved login.
        $("share").click();
        await until(()=>!connection.job,"read stored token");
        check(connection.previewed?.mode === "share" && !$("switchInfo").hidden &&
          !$("enable").hidden && $("enable").label === "Save shared settings" &&
          $("setup").hidden && $("changeFolder").hidden && !$("secret").value &&
          !$("key").value && !root.textContent.includes(fakeToken("initial")) &&
          !await teamRecord(group.id,true) && connection.config === installed &&
          Services.prefs.getStringPref(PREF) === before && await samePAT(), "Switch made an early change");
        await queue(attachment);
        check(calls===1,"Switching enabled native uploads");
        await screenshot(win,"switch");
        $("back").click();
        check(!connection.previewed && connection.config === installed && await samePAT() &&
          !await teamRecord(group.id,true) && !$("personal").hidden, "Switch cancellation changed access");
        report.cancelSwitch = true;
        $("share").click();
        await until(()=>!connection.job,"repeat token review");
        const write = connection.writeSettings;
        connection.writeSettings = () => { throw Error("Simulated preference failure"); };
        $("enable").click();
        await until(()=>!connection.job,"roll back failed switch");
        connection.writeSettings = write;
        check(connection.error && connection.config === installed && await samePAT() &&
          Services.prefs.getStringPref(PREF) === before && !await teamRecord(group.id,true),
          "Failed switch did not restore the personal login and note");
        report.switchRollback = true;
        $("enable").click();
        await until(()=>!connection.job,"save shared token");
        check(connection.config.method === "team" && !$("team").hidden && $("personal").hidden &&
          !$("key").value && $("key").hidden && !connection.previewed,
          "Switch failed: "+connection.status);
        const resumed = new Connection(vault);
        saved = await resumed.localSecret();
        check(saved.teamKey && !saved.access && await resumed.showTeamKey() === saved.teamKey &&
          resumed.config.folder === installed.folder && resumed.config.mirror === installed.mirror &&
          gh.calls.slice(start).every(c=>c.method==="GET"), "Switch changed the destination or touched PDFs");
        resumed.stop();
        report.switchSavedPAT = true;
        await vault.clear();
      } finally {
        connection.store = store;
        Zotero.OSKeyStore = keyStore;
      }
    }
    check(!$("shared").hidden && !$("team").hidden && $("teamMenu").type === "menu" &&
      $("teamMenu").contains($("rotate")) && $("teamMenu").contains($("rekey")), "Missing admin actions");
    const lookup = Zotero.Items.getByLibraryAndKeyAsync;
    try {
      Zotero.Items.getByLibraryAndKeyAsync = async function (libraryID,key,...rest) {
        if (key === connection.config.note) throw Error("Simulated unavailable note");
        return lookup.call(this,libraryID,key,...rest);
      };
      connection.update(connection.status);
      await until(()=>$("note").textContent.includes("unavailable"),"unavailable note status");
      check(!$("syncGroup").hidden && !$("manage").hidden,"Missing controls while loading note");
    } finally { Zotero.Items.getByLibraryAndKeyAsync = lookup; }
    connection.update(connection.status);
    await until(()=>$("note").textContent.includes("Sync Zotero to share"),"loaded note status");
    report.noteLoading = true;
    await screenshot(win, TEST_SWITCH ? "switch-saved" : "connected");
    report.pane = [frame.clientWidth, frame.clientHeight];
    const pane = win.document.getElementById("prefs-content");
    check($("checkRemote").getBoundingClientRect().bottom <= frame.getBoundingClientRect().bottom &&
      pane.scrollWidth <= pane.clientWidth, "Connected view does not fit: "+[pane.scrollWidth,pane.clientWidth]);
    const first = await teamRecord(group.id);
    $("sync").click();
    check(connection.job?.syncing && $("sync").label === "Cancel" &&
      !$("syncGroup").hidden && !$("manage").hidden && $("disconnect").disabled && $("pause").disabled,
      "Sync should keep the native settings in place");
    await until(()=>!connection.job,"manual sync");
    check(!connection.error && $("counts").textContent === "1 matching" &&
      !$("disconnect").disabled && $("sync").label === "Sync now", "Missing compact sync summary");
    await screenshot(win,"synced");
    report.manualSync = true;
    const changes = [first.note.toResponseJSON({version:1})];
    // Transport the exact native citation and attachment JSON separately from
    // the PDF committed to the simulated repository during the first upload.
    checkFiling();
    const records = {
      collections:[topic,nested,reading].map(c=>c.toResponseJSON({version:1})),
      items:[book,attachment,highlight].map(item=>item.toResponseJSON({version:1}))
    };
    const blob = gh.blobs.get(gh.pdfs[0].sha);
    await IOUtils.write(TEST_DIR + "/marker.bin",gh.blobs.get(gh.marker.sha));
    check(new TextDecoder().decode(blob) === samplePdf(), "Incorrect first upload");
    await IOUtils.writeUTF8(TEST_DIR + "/records.json", JSON.stringify(records));
    await IOUtils.writeUTF8(TEST_DIR + "/tree.json", JSON.stringify(gh.tree));
    await IOUtils.write(TEST_DIR + "/blob.bin",blob);
    const teamKey = saved.teamKey;
    const visiblePrefs = Services.prefs.getStringPref(PREF);
    check(teamKey && !saved.access && !visiblePrefs.includes(teamKey) &&
      !visiblePrefs.includes(fakeToken("initial")), "Secret in preferences");
    check(!first.note.getNote().includes(fakeToken("initial")) &&
      !first.note.getNote().includes(teamKey) && !first.note.getNote().includes(gh.repo.full_name) && !first.note.getNote().includes("Literature/Papers"),
      "Team note is not safe to sync");
    check(first.note.getTags().length === 1 && first.note.hasTag(TEAM_TAG), "Settings note tag");
    check(gh.calls.every(c => c.token === fakeToken("initial") && !c.url.includes(c.token)), "Unexpected authentication");
    $("show").click();
    await until(() => $("key").value === teamKey, "show team key");
    check(!$("keyHelp").hidden,"Missing key sharing guidance");
    $("show").click();
    check(!$("key").value && $("key").hidden && $("keyHelp").hidden, "Reveal not cleared");
    report.sharedNote = true;
    // Exercise the real isolated login manager without touching the host keychain.
    try {
      Zotero.OSKeyStore = fakeKeyStore;
      await vault.save(connection.config, saved);
      const changed = makeTeamKey();
      await vault.save(connection.config, {teamKey:changed,access:fakeToken("notpersisted")});
      const retrieved = await vault.load(connection.config);
      check(retrieved.teamKey === changed && !retrieved.access, "Team credentials included something besides the key");
      await vault.clear();
      check(!await vault.find(), "Login removal failed");
      report.loginStore = true;
    } finally { Zotero.OSKeyStore = keyStore; }
    await queue(attachment);
    check(calls === 1, "Native PDF upload was not suppressed");
    await queue(book);
    const personal = await Zotero.Attachments.importFromFile({file: pdf, contentType: "application/pdf"});
    await queue(personal);
    check(calls === 3, "Interference with unrelated content");
    const html = TEST_DIR + "/page.html";
    await IOUtils.writeUTF8(html, "<!doctype html><title>Non-PDF</title>");
    const snapshot = await Zotero.Attachments.importFromFile({file: html, parentItemID: book.id,contentType:"text/html"});
    await queue(snapshot);
    check(calls === 4, "Non-PDF file sync was affected");
    const unrelated = await Zotero.Attachments.importFromFile({file:pdf,libraryID:other.libraryID,contentType:"application/pdf"});
    await queue(unrelated);
    check(calls === 5, "Other group affected");
    report.scope = true;
    const second = await addPDF();
    check(connection.timer, "Auto-sync was not scheduled");
    const previousTimer = connection.timer;
    // Deliver this synthetic event synchronously with the assertion. A
    // background indexing transaction can otherwise queue it until commit.
    await Zotero.Notifier.trigger("modify", "item", [second.id], {[second.id]:{}}, true);
    check(previousTimer !== connection.timer, "Notifier did not schedule sync");
    connection.schedule(1);
    await until(() => !connection.job && gh.pdfs.length === 4, "automatic sync");
    check(gh.blobs.size === 2 && gh.calls.filter(c=>c.method==="POST" && c.url.endsWith("/blobs")).length === 1,
      "Duplicate bytes uploaded");
    report.dedup = true;
    await IOUtils.move(path, path + ".original");
    const restored = await Zotero.Sync.Runner.downloadFile(attachment);
    check(restored.localChanges && await IOUtils.readUTF8(path) === samplePdf(), "Wrong PDF restored");
    report.download = true;
    await IOUtils.move(path, path + ".copy");
    const originalOpen = Zotero.FileHandlers.open;
    let opened = false;
    Zotero.FileHandlers.open = async item => {opened = !!await item.getFilePathAsync();};
    await Zotero.getMainWindow().ZoteroPane.viewAttachment(attachment.id);
    Zotero.FileHandlers.open = originalOpen;
    check(opened, "Reader did not get PDF");
    report.readerHandoff = true;
    // A teammate receives only attachment metadata through Zotero data sync.
    const remote = new Zotero.Item("attachment");
    remote.libraryID = group.libraryID;
    remote.parentID = book.id;
    remote.attachmentLinkMode = Zotero.Attachments.LINK_MODE_IMPORTED_FILE;
    remote.attachmentContentType = "application/pdf";
    remote.attachmentPath = "storage:Teammate – über.pdf";
    await remote.saveTx();
    await gh.seed(group.id, remote.key, new TextEncoder().encode(samplePdf()),"Literature/Papers","Another study");
    check(!await remote.getFilePathAsync(), "Remote attachment should be missing");
    const fresh = await connection.sync();
    check(fresh.downloaded === 1 && await IOUtils.readUTF8(remote.getFilePath()) === samplePdf(),
      "New teammate could not retrieve a PDF");
    report.freshDownload = true;
    const audit = await connection.sync({audit: true});
    check(audit.matched === 3 && !audit.issues.length, "Audit failed");
    report.verified = audit.matched;
    await IOUtils.writeUTF8(path, samplePdf().replace("attachment","conflicting"));
    connection.cache.clear();
    const conflict = await connection.sync();
    check(conflict.issues.length === 1 && (await IOUtils.readUTF8(path)).includes("conflicting"),
      "Local edit was overwritten");
    report.conflict = true;
    const files = new GroupFiles(connection.config, new Map());
    const b = new TextEncoder().encode(samplePdf());
    let refused = false;
    try { await files.writeNew(attachment, b, await digest("SHA-256", b)); }
    catch (e) { refused = e instanceof UserError; }
    check(refused && (await IOUtils.readUTF8(path)).includes("conflicting"), "Overwrote a file");
    const large = new Uint8Array(2*1024*1024);
    large.set(b);
    large.set(new TextEncoder().encode("%%EOF"), large.length - 5);
    check(toBase64(large).length === Math.ceil(large.length / 3) * 4, "Large base64 transfer failed");
    report.binary = true;
    await screenshot(win, "conflict");
    const peer = new Connection({load:async () => ({teamKey})},send,connection.sleep);
    check((await peer.sync()).matched === 2, "Second session could not read team settings");
    async function manageAccess(id) {
      const menu = $("teamMenu").querySelector("menupopup");
      $("teamMenu").open = true;
      await until(()=>menu.state === "open","access menu");
      check(!$(id).disabled && !$(id).hidden, "Missing menu action: "+id);
      menu.activateItem($(id));
      await until(()=>!$("setup").hidden && menu.state === "closed","access menu "+id);
    }
    await manageAccess("rotate");
    $("secret").value = fakeToken("replacement");
    $("sign").click();
    await until(() => !connection.job,"rotation preview");
    check(connection.previewed?.sharing, "Rotation preview: " + connection.status);
    check((await teamRecord(group.id)).sealed === first.sealed, "Rotation made an early write");
    $("enable").click();
    await until(() => !connection.job,"rotation");
    check(connection.config.revision === 2 && teamKey === saved.teamKey, "Rotation: " + connection.status);
    gh.calls.length = 0;
    await peer.sync();
    check(gh.calls.length > 0 && gh.calls.every(c => c.token === fakeToken("replacement")), "Peer did not use new token");
    const replaced = await teamRecord(group.id);
    check(replaced.note.key === first.note.key, "Unexpected second note");
    changes.push(replaced.note.toResponseJSON({version:2}));
    report.rotation = true;
    await manageAccess("rekey");
    $("secret").value = fakeToken("rekeyed");
    $("sign").click();
    await until(() => !connection.job, "rekey preview");
    $("enable").click();
    await until(() => !connection.job, "rekey");
    check(connection.config.revision === 3 && teamKey !== saved.teamKey, "Rekey: " + connection.status);
    const nextKey = saved.teamKey;
    gh.calls.length = 0;
    let denied = false;
    try { await peer.sync(); } catch { denied = true; }
    check(denied && !gh.calls.length, "Former team key still works");
    peer.stop();
    changes.push((await teamRecord(group.id)).note.toResponseJSON({version:3}));
    // Resolve the synthetic conflict before changing the folder.
    await IOUtils.writeUTF8(path,samplePdf());
    connection.cache.clear();
    const pathBeforeMove = gh.pdfs[0].path;
    $("changeFolder").click();
    await until(() => !connection.job, "folder picker");
    check(!$("picker").hidden && $("newFolder").value === "Literature/Papers", "Open folder settings: " + connection.status);
    $("newFolder").value = "Research/Reading list";
    $("choose").click();
    await until(() => !connection.job, "move preview");
    check(connection.previewed?.moves === 3 && !$("move").hidden && gh.pdfs[0].path === pathBeforeMove,
      "Folder changed before save");
    await screenshot(win,"move");
    gh.calls.length = 0;
    $("enable").click();
    await until(() => !connection.job, "move files");
    check(gh.pdfs.length === 6 && gh.tree.every(e => e.path.startsWith("Research/Reading list/")) &&
      connection.config.folder === "Research/Reading list" && connection.config.revision === 4 &&
      gh.calls.filter(c=>c.method==="PATCH").length === 1 && !gh.calls.some(c=>c.url.endsWith("/blobs")),
      "Folder move: " + connection.status);
    changes.push((await teamRecord(group.id)).note.toResponseJSON({version:4}));
    await IOUtils.writeUTF8(TEST_DIR + "/moved.json",JSON.stringify(gh.tree));
    gh.calls.length = 0;
    report.folderMove = true;
    checkFiling();
    report.multiCollection = true;
    report.annotationPreserved = true;
    const setMirror = async (enable,revision) => {
      $("changeFolder").click();
      await until(() => !connection.job,"layout picker");
      $("layout").value = enable ? "collections" : "flat";
      $("layout").dispatchEvent(new win.Event("change"));
      $("choose").click();
      await until(() => !connection.job,"layout preview");
      check(connection.previewed?.moves===3 && connection.config.mirror !== enable,
        "Invalid layout change: "+connection.status);
      if (enable) {
        await screenshot(win,"organize");
        gh.calls.length=0;
        reading.name="Renamed during preview";
        await reading.saveTx();
        $("enable").click();
        await until(()=>!connection.job,"stale filing");
        check(connection.error && connection.status.includes("collections changed") &&
          !connection.config.mirror && connection.config.revision===5 && gh.calls.every(c=>c.method==="GET"),
          "A stale collection preview changed the repository: "+connection.status);
        reading.name="Reading queue";
        await reading.saveTx();
        report.staleCollectionPreview=true;
      }
      gh.calls.length=0;
      $("enable").click();
      await until(()=>!connection.job,"layout change");
      check(connection.config.mirror===enable && connection.config.revision===revision &&
        gh.pdfs.length===(enable ? 6 : 3) && !!gh.marker===enable &&
        gh.calls.filter(c=>c.method==="PATCH").length===1 && !gh.calls.some(c=>c.url.endsWith("/blobs")),
        "Layout switch: "+connection.status);
      changes.push((await teamRecord(group.id)).note.toResponseJSON({version:revision}));
    };
    await setMirror(false,5);
    await IOUtils.writeUTF8(TEST_DIR + "/flat.json",JSON.stringify(gh.tree));
    await setMirror(true,6);
    checkFiling();
    gh.calls.length=0;
    report.layoutSwitch = true;
    check(!JSON.stringify(changes).includes("github_pat_") && !JSON.stringify(changes).includes("zpdf1_"),
      "Plaintext credential in synced note JSON");
    await IOUtils.writeUTF8(TEST_DIR + "/changes.json", JSON.stringify(changes));
    await IOUtils.writeUTF8(TEST_DIR + "/test-keys.json", JSON.stringify([teamKey,nextKey]));
    report.rekey = true;
    check($("pause").checked,"Automatic sync should start checked");
    $("pause").click();
    const reopened = new Connection(store);
    check(!$("pause").checked && connection.config.paused && reopened.config.paused && reopened.config.folder === "Research/Reading list",
      "Pause or folder did not persist");
    await connection.disconnect();
    check(!saved && !Services.prefs.prefHasUserValue(PREF), "Disconnect left credentials");
    await queue(attachment);
    check(calls === 6, "Native sync did not resume");
    group.isAdmin = false;
    await group.saveTx();
    selectMode("join");
    await screenshot(win, "join");
    $("secret").value = teamKey;
    $("sign").click();
    await until(() => !connection.job, "invalid join");
    check(!connection.previewed && !connection.config && !$("secret").value && !gh.calls.length, "Wrong key accepted");
    $("secret").value = nextKey;
    $("sign").click();
    await until(() => !connection.job, "join preview");
    check(connection.previewed, "Join failed: " + connection.status);
    check($("accessWarning").hidden && !$("enable").hidden && !$("enable").disabled, "Join should need no checkbox");
    await screenshot(win, "join-preview");
    $("enable").click();
    await until(() => !connection.job, "join enable");
    check(connection.config.method === "team" && $("team").hidden && saved.teamKey === nextKey, "Member got admin UI");
    check(gh.calls.length && gh.calls.every(c => c.token === fakeToken("rekeyed")), "Join credential failed");
    check($("changeFolder").hidden && connection.config.folder === "Research/Reading list","Member folder access");
    report.join = true;
    await connection.disconnect();
    selectMode("personal");
    $("secret").value = fakeToken("private");
    $("sign").click();
    await until(() => !connection.job, "personal token preview");
    $("enable").click();
    await until(() => !connection.job, "personal token enable");
    check(saved.access === fakeToken("private") && !Services.prefs.getStringPref(PREF).includes(saved.access),
      "Local personal token was not stored separately");
    check($("personal").hidden, "A non-admin saw the switch button");
    report.personal = true;
    await testStorage({group,book,gh,nativeFetch,report,win});
    checkFiling();
    gh.calls.length=0;
    const timerBeforeRename=connection.timer;
    topic.name="Learning research";
    await topic.saveTx();
    check(connection.timer !== timerBeforeRename,"Collection rename did not schedule sync");
    const refiled=await connection.sync();
    check(refiled.refiled===4 && gh.pdfs.filter(e=>e.path.includes("/Learning research/Learning methods/")).length===4,
      "Parent rename did not move nested paths");
    book.setCollections([reading.id]);
    await book.saveTx();
    await connection.sync();
    check(gh.pdfs.length===4 && gh.pdfs.every(e=>e.path.includes("/Reading queue/")),
      "Former collection path still present");
    book.setCollections([]);
    await book.saveTx();
    await connection.sync();
    check(gh.pdfs.length===4 && gh.pdfs.every(e=>e.path.split("/").length===3) &&
      !gh.calls.some(c=>c.url.endsWith("/blobs")),"Unfiled PDF location");
    check(highlight.parentID===attachment.id && await IOUtils.readUTF8(path)===samplePdf(),
      "Reorganization changed local attachment");
    report.rename=true;
    report.unfiled=true;
    nested.parentID=reading.id;
    await nested.saveTx();
    book.setCollections([nested.id]);
    await book.saveTx();
    await connection.sync();
    check(gh.pdfs.every(e=>e.path.includes("/Reading queue/Learning methods/")),"Collection did not reparent");
    nested.deleted=true;
    await nested.saveTx();
    await connection.sync();
    check(gh.pdfs.length===4 && gh.pdfs.every(e=>e.path.split("/").length===3),
      "Trashed collection still had a PDF path");
    report.reparent=true;
    report.trashedCollection=true;
    await connection.disconnect();
    selectMode("app");
    $("client").value = "Iv1234567890abcdefgh";
    $("sign").click();
    await until(() => !connection.job, "legacy device sign-in");
    check(connection.previewed?.secret.access === "ghu_example", "Device login regression");
    $("back").click();
    report.deviceLogin = true;
    await testReplacements({group:other,standalone:unrelated,win,$,report});
    win.close();
    shutdown();
    await queue(attachment);
    check(calls === 7, "Native hook was not restored");
    Zotero.Sync.Storage.Engine.prototype.queueItem = nativeQueue;
    report.ok = true;
  } catch (e) {
    report.error = String(e) + ' ' + e.stack;
  } finally {
    await IOUtils.writeUTF8(TEST_DIR + '/result.json', JSON.stringify(report));
    Services.startup.quit(Components.interfaces.nsIAppStartup.eForceQuit);
  }
};
