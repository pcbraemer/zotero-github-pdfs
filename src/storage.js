// Read missing PDFs from Zotero Storage without changing the existing
// attachment or clearing its directory. No Zotero credential goes to GitHub.
async function zoteroStorageClient() {
  const apiKey = await Zotero.Sync.Data.Local.getAPIKey();
  check(apiKey, "Sign in to Zotero and run a data sync to retrieve existing PDFs.");
  return Zotero.Sync.Runner.getAPIClient({apiKey});
}
async function zoteroFileInfo(group, key) {
  check(Number.isSafeInteger(group) && group > 0 && /^[A-Z0-9]{8}$/.test(key), "Invalid Zotero attachment.");
  const client = await zoteroStorageClient();
  const uri = client.buildRequestURI({libraryType:"group",libraryTypeID:group,target:"items/" + key + "/file"});
  check(uri === "https://api.zotero.org/groups/" + group + "/items/" + key + "/file",
    "Automatic transfers require the standard Zotero Storage server.");
  // Match Zotero's own ZFS controller. The API client's general request
  // wrapper probes unrelated headers which may throw on a cancelled 302.
  return Zotero.HTTP.request("GET",uri,{headers:client.getHeaders(),successCodes:[200,302,404],
    followRedirects:false,noCache:true,anon:true,timeout:60000});
}

// Only the signed URL from the authenticated Zotero response is used here.
// The second request has no API headers, ambient credentials or redirects.
async function readZoteroBytes(location, job) {
  const url = new URL(location);
  const s3 = /^(?:zoterofilestorage\.)?s3(?:[.-]us-east-1)?\.amazonaws\.com$/;
  check(url.protocol === "https:" && !url.port && !url.username && !url.password &&
    (url.hostname === "files.zotero.net" || (s3.test(url.hostname) &&
      (url.hostname.startsWith("zoterofilestorage.") || url.pathname.startsWith("/zoterofilestorage/")))),
    "Unexpected Zotero Storage location. Check your Zotero version.");
  const controller = new (Zotero.getMainWindow().AbortController)();
  job.controller = controller;
  const timer = setTimeout(() => controller.abort(),120000);
  const limit = MAX_PDF + 1024 * 1024; // Room for ZIP headers
  try {
    job.check();
    const response = await fetch(url.href,{method:"GET",credentials:"omit",cache:"no-store",
      redirect:"error",referrerPolicy:"no-referrer",signal:controller.signal});
    check(response.ok && response.status === 200, "Zotero Storage download failed. Retry sync.");
    const size = Number(response.headers.get("Content-Length"));
    check(!size || size <= limit, "Zotero Storage download exceeds the size limit.");
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    while (true) {
      const {done,value} = await reader.read();
      job.check();
      if (done) break;
      length += value.length;
      check(length <= limit, "Zotero Storage download exceeds the size limit.");
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk,offset); offset += chunk.length; }
    return bytes;
  } finally {
    controller.abort();
    clearTimeout(timer);
    job.controller = null;
  }
}

// A multi-file Zotero attachment can be a ZIP. Read its one primary PDF
// into memory. Archive paths are never used as local filenames.
async function primaryPDF(archive, filename) {
  const dir = Zotero.getTempDirectory().path;
  const tmp = PathUtils.join(dir,"ghp-" + Zotero.Utilities.randomString(24) + ".zip");
  const zip = Components.classes["@mozilla.org/libjar/zip-reader;1"].createInstance(Components.interfaces.nsIZipReader);
  await IOUtils.write(tmp,archive,{mode:"create"});
  try {
    zip.open(Zotero.File.pathToFile(tmp));
    const entries = zip.findEntries(null);
    const candidates = [];
    while (entries.hasMore()) {
      const name = entries.getNext();
      const label = name.endsWith("%ZB64") ? Zotero.Utilities.Internal.Base64.decode(name.slice(0,-5)) : name;
      if (/^[^/\\]+\.pdf$/i.test(label)) candidates.push({name,label});
    }
    const choice = candidates.find(c => c.label === filename) || (candidates.length === 1 && candidates[0]);
    check(choice, "Cannot identify the primary PDF in Zotero Storage.");
    const entry = zip.getEntry(choice.name);
    check(entry.realSize > 0 && entry.realSize <= MAX_PDF, "Only PDFs up to 50 MiB are supported.");
    const stream = Components.classes["@mozilla.org/binaryinputstream;1"]
      .createInstance(Components.interfaces.nsIBinaryInputStream);
    stream.setInputStream(zip.getInputStream(choice.name));
    try {
      const pdf = new Uint8Array(entry.realSize);
      for (let i=0; i<pdf.length; i+=65536) {
        pdf.set(stream.readByteArray(Math.min(pdf.length-i,65536)),i);
      }
      return pdf;
    } finally { stream.close(); }
  } finally {
    try { zip.close(); } catch {}
    await IOUtils.remove(tmp,{ignoreAbsent:true});
  }
}

async function zoteroPDF(group,item,job) {
  job.check();
  try {
    const response = await zoteroFileInfo(group,item.key);
    job.check();
    check(response.status !== 404,
      "Missing locally, on GitHub and in Zotero Storage. Ask the contributor to sync the original.");
    const header = name => {
      try { return response.getResponseHeader(name); } catch { return null; }
    };
    const md5 = header("Zotero-File-MD5");
    check(/^[a-f0-9]{32}$/i.test(md5), "Zotero returned incomplete file metadata. Run Zotero sync.");
    const location = header("Location");
    check(location, "No Zotero Storage download URL. Run Zotero sync and retry.");
    let bytes = await readZoteroBytes(location,job);
    if (header("Zotero-File-Compressed") === "Yes") bytes = await primaryPDF(bytes,item.attachmentFilename);
    job.check();
    check(validPDF(bytes), "Zotero Storage returned an invalid or oversized PDF.");
    return {bytes,md5:md5.toLowerCase(),mtime:Number(header("Zotero-File-Modification-Time"))};
  } catch (e) {
    job.check();
    if (e instanceof UserError) throw e;
    throw new UserError("Could not retrieve this PDF from Zotero Storage. Check Zotero sync and try again.");
  }
}
