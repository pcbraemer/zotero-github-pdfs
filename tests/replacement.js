// Real Zotero PDF parser, metadata, transactions and UI. No external service.
async function testReplacements({group,standalone,win,$,report}) {
  const gh = new FakeGitHub();
  fetch = gh.fetch.bind(gh);
  group.libraryVersion = 12;
  await group.saveTx();
  const libraryID = group.libraryID;
  const collections = ["Seminar","Reading group"].map(name=>new Zotero.Collection({name,libraryID}));
  for (const c of collections) await c.saveTx();
  const markSynced = async item => {
    item.version = 9;
    item.synced = true;
    await item.saveTx({skipSyncedUpdate:true});
  };
  standalone.setField("title","Course planning");
  await markSynced(standalone);
  const md5 = new Map();
  async function paper(title,filename="paper.pdf",cloud=true) {
    const parent = new Zotero.Item("journalArticle");
    parent.libraryID = libraryID;
    parent.setField("title",title);
    parent.setCollections(collections.map(c=>c.id));
    await markSynced(parent);
    const item = await Zotero.Attachments.importFromFile({file:TEST_DIR+"/"+filename,
      parentItemID:parent.id,contentType:"application/pdf"});
    if (filename === "links.pdf") {
      item.attachmentLinkMode = Zotero.Attachments.LINK_MODE_IMPORTED_URL;
      item.setField("title","Published PDF");
      item.setField("url","https://example.com/paper.pdf");
      item.setField("accessDate","2026-01-02 12:00:00");
      item.addTag("Seminar copy");
    }
    if (cloud) {
      const digest = await Zotero.Utilities.Internal.md5Async(item.getFilePath());
      md5.set(item.key,digest);
      item.attachmentSyncedHash = digest;
      item.attachmentSyncState = "in_sync";
    }
    await markSynced(item);
    return item;
  }
  const annotate = item => Zotero.Annotations.saveFromJSON(item,{
    key:Zotero.Utilities.generateObjectKey(),type:"highlight",text:"Zotero attachment test",
    comment:"Read this passage",color:"#ffd400",pageLabel:"1",sortIndex:"00000|000000|00066",
    position:{pageIndex:0,rects:[[50,116,194,134]]}
  });
  await IOUtils.writeUTF8(TEST_DIR + "/links.pdf",samplePdf(true));
  const safe = await paper("How students learn together","links.pdf");
  const extra = await paper("Exploring small group discussions");
  const changing = await paper("Feedback in project courses");
  const marked = await paper("Learning with diagrams");
  const highlight = await annotate(marked);
  await Zotero.PDFWorker.export(marked.id,TEST_DIR+"/embedded.pdf",true);
  const embedded = await paper("Guided reading in the classroom","embedded.pdf");
  const linked = await paper("Peer assessment and reflection");
  const note = new Zotero.Item("note");
  note.libraryID = libraryID;
  note.setNote('<p><a href="zotero://open-pdf/groups/'+group.id+'/items/'+linked.key+'?page=1">Read</a></p>');
  await note.saveTx();
  const skip = await paper("Workshop methods","paper.pdf",false);
  const local = Zotero.Sync.Data.Local;
  const request = Zotero.HTTP.request, api = local.getAPIKey, confirm = confirmReplacement;
  let remoteVersion = 12, checks = 0;
  try {
    local.getAPIKey = async () => "fake-zotero-session";
    const prefix = "https://api.zotero.org/groups/"+group.id+"/items";
    Zotero.HTTP.request = async (method,url,opts) => {
      if (!url.startsWith(prefix)) return request.call(Zotero.HTTP,method,url,opts);
      checks++;
      check(method === "GET" && !opts.followRedirects && opts.headers["Zotero-API-Key"] === "fake-zotero-session",
        "Unexpected Zotero request");
      if (url.startsWith(prefix+"?")) {
        check(url.includes("format=versions") && url.includes("since=12"),"Versions query");
        return {status:200,getResponseHeader:name=>name==="Last-Modified-Version" ? String(remoteVersion) : null};
      }
      const key = url.slice(prefix.length).split("/")[1];
      if (!md5.has(key)) return {status:404};
      return {status:302,getResponseHeader:name=>({"Zotero-File-Compressed":"No","Zotero-File-MD5":md5.get(key)})[name]};
    };
    $("group").value = String(group.id);
    $("group").dispatchEvent(new win.Event("change"));
    $("method").value = "personal";
    $("method").dispatchEvent(new win.Event("change"));
    $("checkLocal").click();
    await until(()=>!connection.job,"local review");
    const find = item => connection.review?.rows.find(r=>r.key===item.key);
    const dump = () => connection.status+" "+JSON.stringify(connection.review?.rows.map(r=>[r.title,r.state,r.reasons]));
    check(connection.review?.local && !checks && !gh.calls.length && !$("review").hidden &&
      $("replace").hidden && find(safe)?.state==="local" && find(marked).reasons.join().includes("Zotero annotation") &&
      find(embedded).reasons.join().includes("embedded annotations") && find(linked).reasons.join().includes("references") &&
      find(standalone).reasons.join().includes("standalone") &&
      $("reviewRows").textContent.includes("Learning with diagrams"),"Local check: "+dump());
    report.localReview = report.blockedByName = true;
    await screenshot(win,"local-review");
    $("closeReview").click();
    $("repo").value = gh.repo.full_name;
    $("folder").value = "";
    $("secret").value = "github_pat_" + "r".repeat(48);
    $("sign").click();
    await until(()=>!connection.job,"replacement preview");
    $("enable").click();
    await until(()=>!connection.job,"replacement activation");
    check(connection.config?.group===group.id && connection.result.uploaded===8, "Initial sync: "+connection.status);
    gh.calls.length=0;
    remoteVersion++;
    await connection.reviewPDFs();
    check(find(safe).state==="blocked" && find(safe).reasons.join().includes("group changed") &&
      $("replace").hidden && !safe.deleted,"Stale data accepted: "+dump());
    report.staleReplacementBlocked=true;
    remoteVersion--;
    $("closeReview").click();
    $("checkRemote").click();
    await until(()=>!connection.job,"connected review");
    check(find(safe)?.state==="ready" && find(changing).state==="ready" && find(skip).state==="skip" &&
      $("replace").disabled && !$("replace").hidden && gh.calls.every(c=>c.method==="GET"),"Review: "+dump());
    let refused = false;
    try { await connection.replacePDFs(connection.review,[marked.key]); }
    catch (e) { refused = /only the reviewed/.test(e.message); }
    check(refused && !marked.deleted && gh.calls.every(c=>c.method==="GET"),"Refusal bypassed");
    $("closeReview").click();
    $("checkRemote").click();
    await until(()=>!connection.job,"review after refusal");
    await screenshot(win,"blocked");
    $("selectReady").click();
    check($("replace").textContent.includes("3 PDFs"),"Eligible selection: "+dump());
    await screenshot(win,"review");
    let prompted=0;
    confirmReplacement = (w,name,count) => {
      check(name===group.name && count===3,"Wrong group or count in confirmation");
      return ++prompted > 1;
    };
    $("replace").click();
    check(prompted===1 && !safe.deleted && gh.calls.every(c=>c.method==="GET"),"Cancelled prompt changed records");
    const before = safe.toResponseJSON({version:9});
    const late = await annotate(changing);
    $("replace").click();
    await until(()=>!connection.job,"confirmed replacement");
    check(prompted===2 && find(changing).state==="blocked" && find(changing).reasons.join().includes("Zotero annotation") &&
      !changing.deleted && late.parentID===changing.id && !marked.deleted && highlight.parentID===marked.id &&
      !embedded.deleted && !linked.deleted && !standalone.deleted && !skip.deleted,
      "Missed a blocker: "+dump());
    check(find(safe).state==="done" && find(extra).state==="done" && safe.deleted && extra.deleted &&
      gh.calls.filter(c=>c.method==="PATCH").length===1 && !gh.calls.some(c=>c.method==="POST" && c.url.endsWith("/blobs")),
      "Replacement failed: "+dump());
    check(gh.calls.every(c=>c.token!=="fake-zotero-session"),"Zotero credential escaped");
    const replacement=Zotero.Items.getByLibraryAndKey(libraryID,find(safe).newKey);
    check(replacement && replacement.key!==safe.key && replacement.parentID===safe.parentID &&
      replacement.parentItem.getCollections().length===2 && !replacement.parentItem.deleted &&
      !replacement.attachmentSyncedHash && !replacement.synced && !replacement.version && replacement.hasTag("Seminar copy") &&
      ["title","url","accessDate"].every(f=>safe.getField(f)===replacement.getField(f)) &&
      safe.attachmentLinkMode===replacement.attachmentLinkMode && safe.attachmentFilename===replacement.attachmentFilename &&
      gh.pdfs.filter(e=>e.path.includes("-"+replacement.key+"-")).length===2 &&
      gh.pdfs.filter(e=>e.path.includes("-"+safe.key+"-")).length===2 &&
      await IOUtils.readUTF8(safe.getFilePath())===samplePdf(true) &&
      await IOUtils.readUTF8(replacement.getFilePath())===samplePdf(true),"Replacement metadata or content mismatch");
    await screenshot(win,"replaced");
    const tools = Zotero.Utilities.Internal, originalCopy = tools.copyTextToClipboard;
    let copied = "";
    try {
      tools.copyTextToClipboard = text => { copied = text; };
      $("copyReview").click();
      check(copied.includes(safe.key) && copied.includes(replacement.key) &&
        copied.includes("Learning with diagrams") && copied.includes("Zotero annotation") &&
        !copied.includes("github_pat_") && !copied.includes("example.com") && !copied.includes("zotero://"),
        "Incomplete or overly broad review export");
      report.reviewCopied=true;
    } finally { tools.copyTextToClipboard = originalCopy; }
    report.replacement = report.lateAnnotationRefused = report.oldInTrash = true;
    report.replacementFields = true;
    $("closeReview").click();
    const path=replacement.getFilePath();
    await IOUtils.move(path,TEST_DIR+"/test-backup.pdf");
    await connection.fetchMissing(replacement);
    check(await IOUtils.readUTF8(path)===samplePdf(true),"New attachment cannot be recovered");
    const next = await connection.sync({audit:true});
    check(next.matched===8 && next.waiting===2 && !next.issues.length && gh.calls.every(c=>!c.data?.force),
      "Unexpected verification after replacement");
    report.replacementRecovered=true;
    const after = [safe,replacement].map(item=>item.toResponseJSON({version:13}));
    for (const json of after) json.version = json.data.version = 13;
    await IOUtils.writeUTF8(TEST_DIR+"/replacement.json",JSON.stringify({
      collections:collections.map(c=>c.toResponseJSON({version:9})),
      parent:replacement.parentItem.toResponseJSON({version:9}),before,after,tree:gh.tree,
      marker:toBase64(gh.blobs.get(gh.marker.sha)),
      blob:toBase64(await IOUtils.read(path))
    }));

    // Simulate a change on the server after the Git commit, then an error
    // inside Zotero itself. Both must leave the original active.
    const expected = await Zotero.Utilities.Internal.md5Async(skip.getFilePath());
    md5.set(skip.key,expected);
    skip.attachmentSyncedHash=expected;
    skip.attachmentSyncState="in_sync";
    await markSynced(skip);
    const countItems = () => Zotero.DB.valueQueryAsync("SELECT count(*) FROM items WHERE libraryID=?",libraryID);
    const previousCount = await countItems();
    const reviewed = await connection.reviewPDFs();
    check(find(skip).state==="ready","Race fixture was blocked: "+dump());
    gh.race=()=>{remoteVersion++;};
    await connection.replacePDFs(reviewed,[skip.key]);
    check(find(skip).state==="blocked" && find(skip).reasons.join().includes("group changed") &&
      !skip.deleted && await countItems()===previousCount && await skip.getFilePathAsync(),
      "Remote change after commit was missed: "+dump());
    report.postCommitChangeBlocked=true;
    remoteVersion--;
    const retry = await connection.reviewPDFs();
    const trash = Zotero.Items.trash;
    let attempted=false;
    try {
      Zotero.Items.trash = async ids => { attempted=true; await trash.call(Zotero.Items,ids); throw new Error("Injected failure"); };
      await connection.replacePDFs(retry,[skip.key]);
    } finally { Zotero.Items.trash=trash; }
    report.rollbackState={attempted,oldDeleted:skip.deleted,before:previousCount,after:await countItems(),originalPresent:!!await skip.getFilePathAsync(),attachments:skip.parentItem.getAttachments().length};
    check(attempted && find(skip).state==="blocked" && !skip.deleted && skip.synced && !skip.hasChanged() &&
      await countItems()===previousCount && await skip.getFilePathAsync() &&
      skip.parentItem.getAttachments().length===1,"Transaction failed to roll back: "+dump());
    report.rollback=true;
  } finally {
    local.getAPIKey=api;
    Zotero.HTTP.request=request;
    confirmReplacement=confirm;
    await connection.disconnect();
  }
}

// Consume the first desktop's actual JSON and committed bytes in a fresh,
// read-only profile. The new attachment key is the only way to locate the PDF.
async function testReplacementPeer(report) {
  await connection.disconnect();
  const gh = new FakeGitHub();
  fetch = gh.fetch.bind(gh);
  const group = new Zotero.Group({groupID:45679,name:"Replacement peer",description:"",
    version:1,editable:false,filesEditable:false});
  await group.saveTx();
  const {collections,parent,before,after,tree,blob,marker} =
    JSON.parse(await IOUtils.readUTF8(TEST_DIR+"/replacement.json"));
  const apply = async (type,json) => {
    const result = await Zotero.Sync.Data.Local.processObjectsFromJSON(type,group.libraryID,
      [json],{stopOnError:true});
    check(result[0].processed,"Peer rejected "+type+" "+json.key);
  };
  for (const c of collections) await apply("collection",c);
  await apply("item",parent);
  await apply("item",before);
  const get = key=>Zotero.Items.getByLibraryAndKey(group.libraryID,key);
  check(!get(before.key).deleted,"Original arrived in Trash before migration");
  for (const update of after) await apply("item",update);
  const replacement = get(after[1].key);
  check(get(before.key).deleted && replacement && !replacement.deleted && !await replacement.getFilePathAsync() &&
    replacement.parentKey === parent.key && get(parent.key).getCollections().length===2 &&
    !replacement.attachmentSyncedHash && replacement.hasTag("Seminar copy"),
    "Replacement changed the group citation, tags or collections");
  gh.tree=tree;
  const bytes = Uint8Array.from(atob(blob),c=>c.charCodeAt(0));
  const entry = gh.pdfs.find(e=>e.path.includes("-"+replacement.key+"-"));
  gh.blobs.set(entry.sha,bytes);
  gh.blobs.set(gh.marker.sha,Uint8Array.from(atob(marker),c=>c.charCodeAt(0)));
  await connection.preview({group:group.id,mode:"personal",repo:gh.repo.full_name,readOnly:true,
    secret:"github_pat_"+"r".repeat(48)});
  check(connection.result.downloads===1,"Expected only the new attachment to download");
  await connection.enable();
  const restored = await IOUtils.read(replacement.getFilePath());
  check(restored.length===bytes.length && restored.every((b,i)=>b===bytes[i]) &&
    !await get(before.key).getFilePathAsync() && !connection.result.issues.length &&
    gh.calls.every(c=>c.method==="GET"),"Read-only teammate failed to recover the replacement");
  report.crossProfileReplacement=true;
}
