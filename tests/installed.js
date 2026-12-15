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
    const {AddonManager} = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
    const plugin = await AddonManager.getAddonByID("github-pdfs@zotero-plugins.local");
    if (!plugin?.providesUpdatesSecurely || !AddonManager.shouldAutoUpdate(plugin)) {
      throw Error("Installed XPI is not eligible for native updates");
    }
    report.updateEligible = true;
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
    const field = id => root.querySelector("#ghp-" + id);
    if (!field("help").textContent.includes("sync Zotero") || !field("secret").disabled ||
        !field("browse").disabled) throw Error("No-group guidance missing");
    const group = new Zotero.Group({groupID:45678, name:"New Team", description:"",
      version:1, editable:true, filesEditable:true});
    await group.saveTx();
    if (field("group").options.length !== 2 || field("group").value || !field("sign").disabled ||
        !field("help").textContent.includes("Select your Zotero group")) {
      throw Error("New group did not appear in open settings");
    }
    report.groupRefresh = true;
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
