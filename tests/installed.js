// Separate test-only plugin. Observe the unmodified installer from another scope.
function startup() {
  setTimeout(testInstallation, 500);
}
async function testInstallation() {
  if (Zotero.DataDirectory.dir !== TEST_DIR + "/data") throw Error("Wrong profile");
  const report = {version: Zotero.version, originalXPI: true};
  try {
    for (let i=0; i<80 && !Zotero.GitHubPDFs; i++) await Zotero.Promise.delay(100);
    if (!Zotero.GitHubPDFs) throw Error("Plugin did not load");
    const win = Zotero.Utilities.Internal.openPreferences("github-pdfs-settings");
    for (let i=0; i<80 && !win.document.getElementById("ghp-root")?.dataset.mounted; i++) {
      await Zotero.Promise.delay(100);
    }
    const root = win.document.getElementById("ghp-root");
    if (!root?.dataset.mounted || !root.querySelector("#ghp-sign").disabled ||
        root.querySelector("#ghp-setup").hidden || !root.querySelector("#ghp-syncGroup").hidden ||
        root.querySelector("#ghp-sign").label !== "Check access and preview" || root.querySelector("#ghp-repo").value ||
        root.querySelector("#ghp-client").value ||
        Services.prefs.prefHasUserValue("extensions.github-pdfs.connection")) {
      throw Error("Unexpected defaults in new profile");
    }
    report.ok = true;
    win.close();
  } catch (e) {
    report.error = String(e);
  } finally {
    await IOUtils.writeUTF8(TEST_DIR + "/result.json", JSON.stringify(report));
    Services.startup.quit(Components.interfaces.nsIAppStartup.eForceQuit);
  }
}
function install() {}
function uninstall() {}
function shutdown() {}
function onMainWindowLoad() {}
function onMainWindowUnload() {}
