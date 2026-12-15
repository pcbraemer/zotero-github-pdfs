// Zotero restricts SyncedSettings to its own keys. One ordinary standalone
// group note carries the authenticated ciphertext. Never write the key there.
const TEAM_TAG = "github-pdfs-settings-v1";
const TEAM_TITLE = "GitHub PDFs • Shared library settings";
const TEAM_HEADER = "<p>" + TEAM_TITLE + "</p><p>Encrypted data. Manage in Settings → GitHub PDFs. Do not edit.</p>";
const teamEncoder = new TextEncoder();
const teamDecoder = new TextDecoder("utf-8", {fatal:true});

function compact(bytes) {
  return toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function expand(text) {
  check(typeof text === "string" && /^[A-Za-z0-9_-]+$/.test(text) && text.length <= 4096,
    "Invalid encrypted settings.");
  let bytes;
  try {
    bytes = Uint8Array.from(atob(text.replace(/-/g,"+").replace(/_/g,"/")), char => char.charCodeAt(0));
  } catch { throw new UserError("Invalid encrypted settings."); }
  check(compact(bytes) === text, "Invalid encrypted settings.");
  return bytes;
}
function makeTeamKey() {
  return "zpdf1_" + compact(crypto.getRandomValues(new Uint8Array(32)));
}
async function teamCipher(key) {
  check(typeof key === "string" && /^zpdf1_[\w-]{43}$/.test(key),
    "Enter your team key. Ask a group administrator for it privately.");
  return crypto.subtle.importKey("raw", expand(key.slice(6)), "AES-GCM", false, ["encrypt","decrypt"]);
}
function teamParameters(group, note, revision, iv, format) {
  check(Number.isSafeInteger(group) && group > 0 && /^[A-Z0-9]{8}$/.test(note)
    && Number.isSafeInteger(revision) && revision > 0 && iv.length === 12, "Invalid team settings identity.");
  return {name:"AES-GCM", iv, tagLength:128,
    additionalData:teamEncoder.encode(["github-pdfs",format,group,note,revision].join("|"))};
}
async function sealTeam(config, access, key) {
  const {group, note, revision, repo, id, branch} = config;
  validateSetup({group, repo, method:"team"});
  check(Number.isSafeInteger(id) && id > 0 && typeof branch === "string" && branch.length > 0 &&
    branch.length < 256, "Check the private repository before sharing settings.");
  const secret = personalAuth(access, true);
  // Older plugins must stop before writing to an unfamiliar folder layout.
  const folder = storageFolder(group,config.folder);
  check(config.mirror === undefined || typeof config.mirror === "boolean","Invalid folder layout.");
  const bytes = teamEncoder.encode(JSON.stringify({repo, id, branch, folder, mirror:!!config.mirror, access:secret.access}));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  try {
    const cipher = await crypto.subtle.encrypt(teamParameters(group,note,revision,iv,3), await teamCipher(key), bytes);
    return ["ZPDF3", revision, compact(iv), compact(new Uint8Array(cipher))].join(".");
  } finally { bytes.fill(0); }
}
async function openTeam(group, note, sealed, key) {
  const cipher = await teamCipher(key);
  check(typeof sealed === "string" && sealed.length <= 4096, "Invalid encrypted settings.");
  const parts = sealed.split(".");
  check(parts.length === 4 && /^ZPDF[123]$/.test(parts[0]) && /^[1-9]\d{0,14}$/.test(parts[1]),
    "Unsupported team settings format. Sync Zotero or update the plugin.");
  const revision = Number(parts[1]);
  const format = Number(parts[0].slice(-1));
  const params = teamParameters(group, note, revision, expand(parts[2]), format);
  let data, bytes;
  try {
    bytes = new Uint8Array(await crypto.subtle.decrypt(params, cipher, expand(parts[3])));
    data = JSON.parse(teamDecoder.decode(bytes));
  } catch {
    throw new UserError("Cannot unlock this group’s settings. Check the team key and sync Zotero.");
  } finally { bytes?.fill(0); }
  const {repo,id,branch,access} = data;
  check(format === 1 || typeof data.folder === "string" && data.folder, "Missing shared folder.");
  const folder = storageFolder(group, format === 1 ? undefined : data.folder);
  check(format < 3 || typeof data.mirror === "boolean","Missing shared folder layout.");
  const mirror = format === 3 && data.mirror;
  validateSetup({group, repo, method:"team"});
  check(Number.isSafeInteger(id) && id > 0 && typeof branch === "string" && branch && branch.length < 256,
    "Invalid shared repository information.");
  const fingerprint = await digest("SHA-256", teamEncoder.encode(sealed));
  return {config:{method:"team", group, note, revision, repo, id, branch, folder, mirror, fingerprint},
    auth: personalAuth(access, true)};
}
function matchTeam(expected, actual) {
  check(expected.group === actual.group && expected.note === actual.note &&
    expected.id === actual.id && expected.repo === actual.repo && expected.branch === actual.branch,
    "The shared destination changed. Check with your group before reconnecting.");
  check(actual.revision > expected.revision ||
    (actual.revision === expected.revision && actual.fingerprint === expected.fingerprint && !!expected.mirror === !!actual.mirror &&
      storageFolder(expected.group,expected.folder) === storageFolder(actual.group,actual.folder)),
    "Older or conflicting group settings detected. Sync Zotero and check with your administrator.");
}
function teamMarkup(sealed) {
  return TEAM_HEADER + "<p>" + sealed + "</p>";
}
function parseTeamMarkup(text) {
  // Accept whitespace between paragraphs, but never silently overwrite notes
  // with extra text, unsupported markup or more than one settings block.
  const normalized = text.trim().replace(/<\/p>\s+<p>/g, "</p><p>");
  const sealed = normalized.match(/<p>(ZPDF[123]\.[A-Za-z0-9_.-]{1,4096})<\/p>$/)?.[1];
  check(sealed && normalized === teamMarkup(sealed), "The shared settings note was edited. Restore it before syncing.");
  return sealed;
}

function adminGroup(id) {
  const group = groupFor(id);
  check(group.editable && group.isAdmin,
    "A Zotero group administrator must set or rotate the team token.");
  return group;
}
async function teamRecord(groupID, allowMissing = false) {
  const group = groupFor(groupID);
  await group.waitForDataLoad("item");
  const items = await Zotero.Items.getAll(group.libraryID, true, false);
  const records = items.filter(item => item.libraryID === group.libraryID && item.isNote()
    && item.isTopLevelItem() && !item.deleted && item.hasTag(TEAM_TAG));
  check(records.length <= 1, "Multiple team settings notes found. Resolve the duplicate in Zotero first.");
  const note = records[0];
  if (!note) {
    check(allowMissing, "No shared settings found. Sync Zotero and check the selected group.");
    return null;
  }
  await note.loadDataType("note");
  const sealed = parseTeamMarkup(note.getNote());
  return {note, sealed};
}
async function loadTeam(group, key, expected, job) {
  const {note,sealed} = await teamRecord(group);
  const opened = await openTeam(group,note.key,sealed,key);
  if (expected) matchTeam(expected,opened.config);
  if (job) {
    // Refuse to continue on a stale credential if Zotero receives a rotation.
    const checkJob = job.check.bind(job);
    job.check = () => {
      checkJob();
      const current = Zotero.Items.getByLibraryAndKey(groupFor(group).libraryID,note.key);
      check(current && !current.deleted && current.isNote() && current.hasTag(TEAM_TAG) &&
        parseTeamMarkup(current.getNote()) === sealed, "Shared settings changed. Run sync again.");
    };
  }
  return {...opened, sealed, synced:!!note.synced};
}
async function putTeam(config, sealed, previous, job, beforeCommit) {
  const {group,note} = config;
  adminGroup(group);
  job.check();
  await Zotero.DB.executeTransaction(async () => {
    const found = await teamRecord(group, true);
    const library = adminGroup(group);
    let item;
    if (previous) {
      check(found && found.note.key === note && found.sealed === previous,
        "Team settings changed before saving. Sync Zotero and try again.");
      item = found.note;
    } else {
      check(!found, "Shared settings already exist. Join with the existing key instead.");
      item = new Zotero.Item("note");
      item.libraryID = library.libraryID;
      item.key = note;
      await item.loadPrimaryData();
      check(!item.id, "The note key is in use. Try the setup again.");
      item.addTag(TEAM_TAG);
    }
    job.check();
    item.setNote(teamMarkup(sealed));
    await item.save();
    if (beforeCommit) {
      job.check();
      adminGroup(group);
      beforeCommit();
    }
  });
}
