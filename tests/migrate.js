// A real Zotero attachment, API client, native fetch body, MD5 check and
// temporary file placement. Both network boundaries are replaced locally.
async function testStorage({group,book,gh,nativeFetch,report,win}) {
  const zip = await IOUtils.read(TEST_DIR + "/storage-fixture.zip");
  check(new TextDecoder().decode(await primaryPDF(zip,"paper.pdf")) === "%PDF-1.6\nCompressed paper\n%%EOF",
    "ZIP extraction selected the wrong file");
  report.cloudZIP = true;
  const item = new Zotero.Item("attachment");
  item.libraryID = group.libraryID;
  item.parentID = book.id;
  item.attachmentLinkMode = Zotero.Attachments.LINK_MODE_IMPORTED_FILE;
  item.attachmentContentType = "application/pdf";
  item.attachmentPath = "storage:missing.pdf";
  item.version = 2;
  item.synced = true;
  await item.saveTx({skipSyncedUpdate:true});
  const annotation=await Zotero.Annotations.saveFromJSON(item,{
    key:Zotero.Utilities.generateObjectKey(),type:"highlight",text:"Zotero migration  test",
    comment:"Keep the original annotation",color:"#ffd400",pageLabel:"1",sortIndex:"00000|000000|00066",
    position:{pageIndex:0,rects:[[50,116,194,134]]}
  });
  const originalKey = item.key, originalState = item.attachmentSyncState;
  const data = samplePdf().replace("attachment test","migration  test");
  const content = new TextEncoder().encode(data);
  const local = Zotero.Sync.Data.Local;
  const request = Zotero.HTTP.request, api = local.getAPIKey, transport = fetch;
  const url = "https://api.zotero.org/groups/" + group.id + "/items/" + item.key + "/file";
  const signed = "https://files.zotero.net/synthetic.pdf?session=synthetic-signature";
  let metadata = 0, reads = 0, md5 = "0".repeat(32);
  try {
    local.getAPIKey = async () => "fake-zotero-session";
    Zotero.HTTP.request = async (method,uri,opts) => {
      if (uri !== url) return request.call(Zotero.HTTP,method,uri,opts);
      check(method === "GET" && opts.followRedirects === false &&
        opts.headers["Zotero-API-Key"] === "fake-zotero-session" && !opts.headers.Authorization,
        "Unexpected Zotero request");
      metadata++;
      const headers = {Location:signed, "Zotero-File-Compressed":"No","Zotero-File-MD5":md5,
        "Zotero-File-Modification-Time":"1770000000000"};
      return {status:302, getResponseHeader(k) {
        if (!(k in headers)) throw new Error("Missing HTTP header");
        return headers[k];
      }};
    };
    fetch = async (target,init) => {
      if (target !== signed) return transport(target,init);
      check(!init.headers && init.credentials === "omit" && init.redirect === "error","Cloud headers");
      reads++;
      return nativeFetch("data:application/pdf;base64," + toBase64(content));
    };
    const plan = await connection.sync({audit:true});
    check(plan.fromZotero === 1 && !metadata && !reads && !await item.getFilePathAsync(), "Audit transferred a PDF");
    const count = gh.tree.length;
    const bad = await connection.sync();
    check(bad.issues.some(v=>v.includes("checksum mismatch")) && !await item.getFilePathAsync() &&
      gh.tree.length === count,"Bad cloud checksum: " + JSON.stringify(bad.issues));
    md5 = Zotero.Utilities.Internal.md5(data);
    const result = await connection.sync();
    check(result.verified === 1 && result.recovered === 1 && result.uploaded === 1 &&
      metadata === 2 && reads === 2 && gh.tree.length === count+2 &&
      await IOUtils.readUTF8(item.getFilePath()) === data,"Cloud migration: " + JSON.stringify(result));
    check(gh.calls.every(c=> c.token !== "fake-zotero-session" && !c.url.includes("synthetic-signature")),
      "Zotero credential escaped");
    await screenshot(win,"transfer");
    const next = await connection.sync();
    check(next.recovered === 0 && !next.uploaded && reads === 2 && metadata === 2,"Repeated migration");
    const kept=Zotero.Items.getByLibraryAndKey(group.libraryID,originalKey);
    const highlight=Zotero.Items.getByLibraryAndKey(group.libraryID,annotation.key);
    check(kept && kept.id===item.id && !kept.deleted && kept.parentID===book.id &&
      kept.attachmentSyncState===originalState && highlight && highlight.parentID===kept.id &&
      highlight.annotationComment==="Keep the original annotation","Migration changed Zotero attachment or highlight");
    report.cloudMigration = true;
    report.cloudAnnotationPreserved = true;
  } finally {
    local.getAPIKey = api;
    Zotero.HTTP.request = request;
    fetch = transport;
  }
}
