// Feed Zotero's own sync processor the note JSON exported by another clean
// desktop. Only this test fixture supplies unlock keys through a separate file.
const startTeammate = startup;
startup = async function (...args) {
  if (Zotero.DataDirectory.dir !== TEST_DIR + "/data") throw Error("Wrong profile");
  const report = {version:Zotero.version};
  const gh = new FakeGitHub();
  fetch = gh.fetch.bind(gh);
  try {
    await startTeammate(...args);
    const group = new Zotero.Group({groupID:45678, name:"Another Desktop", description:"",
      version:1, editable:false, filesEditable:false});
    await group.saveTx();
    const [first,second,third,fourth,fifth,sixth] = JSON.parse(await IOUtils.readUTF8(TEST_DIR + "/changes.json"));
    const [teamKey,nextKey] = JSON.parse(await IOUtils.readUTF8(TEST_DIR + "/test-keys.json"));
    const apply = async object => {
      const result = await Zotero.Sync.Data.Local.processObjectsFromJSON("item",group.libraryID,
        [JSON.parse(JSON.stringify(object))], {stopOnError:true});
      check(result[0].processed, "Zotero rejected settings note");
      const received = await teamRecord(group.id);
      check(received.note.synced && received.note.key === object.key, "Unexpected synced record");
    };
    const tokensMatch = label => gh.calls.length && gh.calls.every(c => c.token ===
      "github_pat_" + label.padStart(48, "x"));
    let saved;
    connection.store = {save:async (c, a) => { saved = a; },load:async () => saved, clear:async () => {}};
    await apply(first);
    const {collections,items} = JSON.parse(await IOUtils.readUTF8(TEST_DIR + "/records.json"));
    const [book,pdf,highlight]=items;
    for (const json of collections) {
      const result = await Zotero.Sync.Data.Local.processObjectsFromJSON("collection",group.libraryID,
        [json], {stopOnError:true});
      check(result[0].processed, "Zotero rejected a collection");
    }
    for (const json of items) {
      const result = await Zotero.Sync.Data.Local.processObjectsFromJSON("item",group.libraryID,
        [json], {stopOnError:true});
      check(result[0].processed, "Zotero rejected a citation or attachment");
    }
    const local = Zotero.Items.getByLibraryAndKey(group.libraryID,pdf.key);
    check(local.parentKey === book.key && !await local.getFilePathAsync(), "Unexpected attachment");
    gh.tree = JSON.parse(await IOUtils.readUTF8(TEST_DIR + "/tree.json"));
    const blob = await IOUtils.read(TEST_DIR + "/blob.bin");
    gh.blobs.set(gh.pdfs[0].sha,blob);
    gh.blobs.set(gh.marker.sha,await IOUtils.read(TEST_DIR+"/marker.bin"));
    await connection.preview({group:group.id,mode:"join",secret:teamKey});
    check(connection.result.downloads === 1 && !await local.getFilePathAsync(), "Download preview");
    await connection.enable();
    check(tokensMatch("initial") && saved.teamKey === teamKey, "Join on new desktop");
    report.freshJoin = true;
    check(connection.result.downloaded === 1 && connection.config.mirror &&
      gh.calls.filter(c=>c.url.endsWith("/blobs/"+gh.pdfs[0].sha)).length===1 &&
      gh.calls.every(c => c.method === "GET"),
      "Expected an isolated read-only download");
    const bytes = await IOUtils.read(local.getFilePath());
    check(bytes.length === blob.length && bytes.every((b,i) => b === blob[i]), "Second desktop PDF differs");
    report.crossProfilePDF = true;
    gh.calls.length = 0;
    await apply(second);
    await connection.sync();
    check(tokensMatch("replacement") && connection.config.revision === 2, "Rotation did not propagate");
    report.replaced = true;
    gh.calls.length = 0;
    await apply(third);
    let rejected = false;
    try { await connection.sync(); } catch { rejected = true; }
    check(rejected && !gh.calls.length, "Old key used after team change");
    await connection.preview({group:group.id,mode:"join",secret:nextKey});
    await connection.enable();
    await connection.sync();
    check(tokensMatch("rekeyed") && connection.config.revision === 3, "New key not accepted");
    report.rejoined = true;
    gh.calls.length = 0;
    gh.tree = JSON.parse(await IOUtils.readUTF8(TEST_DIR + "/moved.json"));
    let stale = false;
    try { await connection.sync(); } catch (e) { stale = /moved/.test(e.message); }
    check(stale && gh.calls.every(c => c.method === "GET"),"Old folder remained writable");
    await apply(fourth);
    const afterMove = await connection.sync();
    check(connection.config.folder === "Research/Reading list" && afterMove.matched === 1 &&
      gh.calls.every(c => c.method === "GET"),"Shared folder change did not propagate");
    report.folderFollowed = true;
    const [topic,nested,reading]=collections.map(c=>Zotero.Collections.getByLibraryAndKey(group.libraryID,c.key));
    const memberships=Zotero.Items.getByLibraryAndKey(group.libraryID,book.key).getCollections();
    const annotation=Zotero.Items.getByLibraryAndKey(group.libraryID,highlight.key);
    check(nested.parentID===topic.id && memberships.length===2 && memberships.includes(nested.id) &&
      memberships.includes(reading.id),"Collection memberships did not survive on the second desktop");
    check(annotation.parentID===local.id && annotation.annotationComment==="Read this passage",
      "Annotation missing after move on second desktop");
    report.crossProfileCollections=true;
    report.crossProfileAnnotation=true;
    gh.calls.length = 0;
    gh.tree=JSON.parse(await IOUtils.readUTF8(TEST_DIR + "/flat.json"));
    await apply(fifth);
    check((await connection.sync()).matched===1 && !connection.config.mirror,"Flat layout change lost");
    gh.tree=JSON.parse(await IOUtils.readUTF8(TEST_DIR + "/moved.json"));
    await apply(sixth);
    check((await connection.sync()).matched===1 && connection.config.mirror &&
      gh.calls.every(c=>c.method==="GET"),"Collection layout change lost");
    report.layoutFollowed=true;
    gh.calls.length=0;
    const damaged = JSON.parse(JSON.stringify(sixth));
    damaged.version = damaged.data.version = 7;
    damaged.data.note = damaged.data.note.replace(/ZPDF3\.6\./, "ZPDF3.7.");
    await apply(damaged);
    let protectedNote = false;
    try { await connection.sync(); } catch { protectedNote = true; }
    check(protectedNote && !gh.calls.length, "Modified ciphertext triggered API access");
    report.tamperBlocked = true;
    group.archived = true;
    await group.saveTx();
    let archived = false;
    try { await connection.sync(); } catch (e) { archived = /archived/.test(e.message); }
    check(archived && !gh.calls.length, "Archived group allowed GitHub activity");
    report.archivedBlocked = true;
    await testReplacementPeer(report);
    report.ok = true;
  } catch (e) {
    report.error = String(e) + " " + e.stack;
  } finally {
    await IOUtils.writeUTF8(TEST_DIR + "/result.json", JSON.stringify(report));
    Services.startup.quit(Components.interfaces.nsIAppStartup.eForceQuit);
  }
};
