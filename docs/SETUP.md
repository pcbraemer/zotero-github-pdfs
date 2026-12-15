# Setup guide

Use Zotero 10.0.x desktop. Download the `.xpi` from the [latest release](https://github.com/pcbraemer/zotero-github-pdfs/releases/latest). Install it from **Tools → Plugins → gear → Install Plugin From File…**. Sync Zotero to load the group. Leave data sync on for citations, notes, attachment records and annotations. Open **Settings → GitHub PDFs**.

**Test with a disposable group first.** Enabling sync covers every eligible PDF in the chosen group, including those outside the current collection. Only run one file-sync plugin for this group.

## Plugin updates

**Upgrading from v0.6.0 or earlier?** Each desktop needs one manual upgrade. The old installer has a placeholder update address. Install the latest `.xpi` over the existing plugin without disconnecting or uninstalling it. **Shared token** keeps the existing team key. **Personal token** users can keep their setup or [switch to shared access](#switch-an-existing-personal-token).

**Starting with v0.7.0**, leave **Tools → Plugins → gear → Update Plugins Automatically** enabled. Zotero checks about once a day while running. Use **Check for Updates** in the same menu to check now. If you have disabled updates for this plugin individually, change its automatic updates setting back to the default or enable it.

Zotero reads `updates.json` from the latest stable GitHub release and verifies the compatible installer against the published SHA-256 checksum. You only install the `.xpi`. Checking for updates works without a GitHub account, a team key or access to the private PDF repository. The **Sync automatically every 10 minutes** checkbox controls PDF transfers separately.

## Repository owner

1. Create a dedicated [private GitHub repository](https://github.com/new). Initialize it with a README so a default branch exists and allow direct writes to that branch. Keep papers separate from the plugin source. The plugin refuses public, internal, archived and forked repositories.
2. As a Zotero group owner or administrator, select your private group, choose **Set up shared token** and enter the repository as `owner/name`. Check the group’s privacy on zotero.org. The plugin can verify GitHub visibility but cannot check Zotero group visibility.
3. Choose **Create token on GitHub**. On GitHub verify the owner, choose **Only select repositories**, select **only the private PDF repository** and grant **Contents → Read and write**. Leave other optional permissions off. The link suggests a 30-day expiration. Use a new [fine-grained token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) and record its expiry. The plugin checks read access but cannot verify that you excluded every other repository or permission.
4. Paste the token in Zotero. Enter the [storage folder](#storage-folder-and-filenames) and select **Check access and preview**. Use **Browse…** to see existing folders or choose how to organize the PDFs. The preview reads the repository without uploading anything.
5. Review the group, repository, branch, folder, file counts and issues. Check the sample filename if you have local files ready for upload. **Back** discards the preview. **Save shared settings** creates the encrypted note and starts syncing PDFs immediately. If you selected a different folder for existing GitHub PDFs, review the move and use **Move PDFs and save**.
6. Run normal Zotero sync. The pane distinguishes a locally saved note from one Zotero marks synced. Under **Shared library settings**, select **Show team key**. Store the key safely and give it to the team once through a separate secure channel. It hides after a minute or when the window loses focus. Keep it out of Zotero, GitHub and the plugin package.

![Preview showing the group, branch, file counts and direct save action](preview.png)

The standalone note **GitHub PDFs • Shared library settings** contains the encrypted token and destination. Leave its text and tag intact. Anyone with a copy of the note and the key can recover the token and exercise **all** its permissions, even with a read-only Zotero role. GitHub attributes shared requests to the token owner and [advises against sharing personal access tokens](https://docs.github.com/en/rest/authentication/keeping-your-api-credentials-secure). Choose [individual access](#individual-access) for separate identities or enforceable per-person permissions.

## Storage folder and filenames

The folder is relative to the repository root on the default branch. For example, enter `Literature/Papers` to use it as the storage root. Leave the field blank to use the detected folder, or `zotero-pdfs/v1/<groupID>` for a new repository. A new folder appears in GitHub once the first PDF is committed. Use forward slashes between folders. Omit leading and trailing slashes, hidden folders and reserved file characters.

![Choosing an existing folder on the default branch](folders.png)

### Folder layout

**Match Zotero collections** is the default for new repositories. Each [Zotero collection or subcollection](https://www.zotero.org/support/collections_and_tags) becomes a folder when it contains a PDF. Here is how three papers might look in GitHub. The example shortens the filenames.

```text
Literature/Papers/
├── Education/
│   ├── Learning methods/
│   │   └── The science of learning … .pdf
│   └── Teaching in groups … .pdf
├── Reading queue/
│   └── The science of learning … .pdf
└── An unfiled paper … .pdf
```

- A child PDF follows its parent paper. A standalone PDF follows its own collections. Only direct memberships create paths. A paper filed in a subcollection gets a path in that subcollection. To have it appear in the parent folder too, add it to the parent collection in Zotero.
- In this example, *The science of learning* is in two collections. Both paths reference the same Git blob. The plugin transfers one PDF per attachment. A conventional checkout or ZIP download of the entire repository can materialize a file at each path.
- Rename, move or remove collections in Zotero. A full sync with write access updates the paths in GitHub. Removing the last membership leaves the PDF directly in the storage folder. Deleting the Zotero attachment itself leaves the existing GitHub paths in place.
- Folder names are visible to repository readers. Unsafe characters become spaces. Very long names are shortened. When sibling names would overlap, the plugin appends each collection’s stable Zotero key to distinguish them. Tags and saved searches do not create folders.
- **One folder for all PDFs** keeps all files directly in the storage folder, independent of collections. Existing single-folder repositories use this option until you switch.

The filename inside each destination follows this pattern.

```text
<Paper title> - Z<groupID>-<attachmentKey>-<SHA-256>.pdf
```

The previous layout used only the attachment key and hash as the filename. The new name uses the parent paper’s title. Without one it uses a descriptive attachment title or the local filename. It removes unsafe characters, shortens long titles and keeps the full 64-character hash. Papers with the same title remain distinguishable. Subsequent citation edits leave an existing named PDF in place. GitHub readers can see the titles, filenames, PDF contents and commit history.

### Changing the folder

1. Update all desktops to version 0.4.0 or later before switching. Run Zotero data sync. For shared access use an administrator’s desktop. For personal access coordinate the change with the other contributors.
2. Select **Settings → GitHub PDFs → Change folder**. Keep the current storage root or enter another path. Select **Match Zotero collections** or **One folder for all PDFs** under **Folder layout**, then choose **Preview folder**.
3. Review the root, folder counts, sample paths and number of PDFs changing location. Select **Move PDFs and save**. The plugin reuses the existing PDF contents and updates the managed paths in one commit. Other files stay put. If no PDFs need to move, choose **Save layout** or **Save folder**.
4. With a shared token, run Zotero sync on the admin’s desktop and then on each team member’s desktop. The same key unlocks the updated note. With individual access, select the detected location and layout on each desktop via **Change folder**. A stale desktop stops when it detects the move.

![Preview of an upgrade from one folder to Zotero collection folders](organize.png)

![Preview of moving the storage root, keeping subcollections](move.png)

Leave managed filenames and the small `.zotero-collections.json` file alone in GitHub. It identifies the collection root and records the last Zotero library version used for a change. It contains no credentials. Changes made directly in GitHub never edit your Zotero collections. If a folder move reaches GitHub before the shared note is saved, sync Zotero and reopen **Change folder** on the admin’s desktop. Select the location already on GitHub, save it and sync Zotero again.

## Each teammate

1. Accept the Zotero group invitation and run Zotero sync. For shared access you only need the team key from the administrator. No GitHub account, Git installation or GitHub App is required.
2. Open **Settings → GitHub PDFs**. Choose the shared library in **Zotero group** first. Then set **Access** to **Join with team key**, paste the `zpdf1_…` key and click **Unlock and preview**. **Download only on this computer** turns off local uploads. It does not reduce the token’s permissions. The plugin also respects Zotero’s file editing setting.
3. Check the destination and file counts. Select **Enable sync**. Keep Zotero open until it finishes. If an issue appears, click the attachment key to find the item.

![Joining a group with the separate team key](join.png)

The plugin saves the team key locally using the OS key store and Zotero’s login manager. If the key store is unavailable the session stays in memory. Use **Enter team key** after restarting.

## Switch an existing personal token

The group owner or an administrator can enable shared access using the fine-grained token already on this computer. The switch keeps the private repository, branch, folder, collection layout, local download-only choice and automatic sync setting. It does not move or reupload PDFs.

1. Run Zotero data sync first. Under **Settings → GitHub PDFs → Shared library settings**, choose **Switch to shared token…**.

   ![An admin’s personal connection with the switch button](personal.png)

2. Check the group and destination. Use **Review token permissions on GitHub…** to check that the token only grants access to the intended private PDF repository. For uploads, grant **Contents → Read and write**. The plugin checks repository access but cannot detect excess permissions. Anyone holding both the note and the key can use all of them.

   ![Review of the existing destination and token permissions before saving](switch.png)

3. Choose **Back** to stay in personal mode, or **Save shared settings** to create the encrypted group note. Sync Zotero, then select **Show team key**. Store the key safely and send it separately through a secure channel. Keep the note and the key separate. Follow [Each teammate](#each-teammate) on the other computers.

If you use a classic token, first use **Replace token…** on the Access row to save a fine-grained token. If shared settings already exist, ask the administrator for the current key. The switch refuses to overwrite a team note. If the keychain is locked, unlock it and retry. A session-only sign-in stays session-only, so keep a secure copy of the new key before quitting Zotero.

## Replace or revoke access

- **Routine renewal** — Before the token expires, sync Zotero. An administrator selects **Manage access → Replace token…**, previews a new token scoped to the same repository and saves. Sync Zotero again. Teammates receive the replacement through the same note using their existing key. Revoke the old token in [GitHub token settings](https://github.com/settings/personal-access-tokens).
- **Departure or suspected leak** — Revoke the old token on GitHub immediately and remove any direct repository and group access. Select **Manage access → Replace token and key…** with a fresh token. Save, sync Zotero and privately distribute the new key to the remaining members. They sync Zotero and select **Enter team key → Unlock and preview → Apply change**. Removing someone from Zotero alone leaves old copies of the token usable until it is revoked. Previously downloaded files stay on their computers.
- **Lost key** — Ask an administrator with a working setup to use **Show team key**. If no one has the key, revoke the token. Coordinate a fresh setup using the same repository after backing up the group and retiring the old settings note. Never paste a token into a Zotero note.

## Individual access

Choose **Personal token** to keep a credential local to one desktop. Each user needs repository access and a token that can access the repository. Select **Download only on this computer** before opening the token link for a read-only token. GitHub [limits fine-grained tokens for outside collaborators](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens). Classic tokens can have broad access and are accepted only in personal mode. After preview, select **Enable sync**. To renew, use **Replace token**.

### Optional GitHub App

A team that wants separate GitHub sign-ins can use device flow.

1. Create the private repository as above.
2. Invite each user as a repository collaborator and have them accept.
3. In GitHub **Settings → Developer settings → GitHub Apps**, choose [New GitHub App](https://github.com/settings/apps/new). This is an app registration. You do not need to deploy a server or publish the plugin source. Use a neutral name and a valid homepage you control. Keep private project information out of public fields.
4. Enable **Device flow**. Leave token expiration enabled. Do not request authorization during installation. Leave the callback and setup URLs blank where optional. Disable the webhook. No webhook server, client secret or private key is needed by this plugin.
5. Under repository permissions choose **Contents → Read and write**. GitHub adds Metadata read access. Leave other optional permissions off.
6. For teammates with separate personal accounts choose **Any account**. This makes the app registration public so those users can authorize it. The PDF repository must stay private. A private app registration can restrict authorization to the owner or owning organization. Review [GitHub’s visibility rules](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/making-a-github-app-public-or-private).
7. After registering, choose **Install App**, select the owner account, then **Only select repositories**. Select only the dedicated private PDF repository. Never install this app across all your repositories.
8. Give the team the exact Zotero group name, the repository in `owner/name` form, the app name to expect, and the **Client ID** beginning with `Iv`. This is distinct from the numeric App ID. Never distribute credentials. Each person authorizes the already installed app with their own GitHub account.

The repository owner needs to install the GitHub App once. Each teammate signs in separately. The app can only act within the intersection of its installation permissions and that user’s access. See [GitHub App registration](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) and [device flow](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app).

In Zotero choose **GitHub App**, enter the repository and client ID, and select **Sign in and preview**. Open **github.com/login/device** and type the code shown in your own Zotero window. Check the app’s name and permissions. Return to Zotero and select **Enable sync**. The app normally renews expiring user tokens through [GitHub’s refresh flow](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens).

## Pilot and migration

- Use two desktop profiles and a disposable group with one self-created test PDF. Check that the first computer uploads it, the other downloads it, and an annotation made in Zotero appears on the first after normal Zotero data sync. Restart both and verify a PDF opens offline.
- Back up your library, leave Zotero data sync enabled and run it before the preview. Start on a computer that can edit group files and write to the private repository. Avoid adding files from other desktops during migration.
- Review the counts. The pane hides zero counts. **To upload** counts local PDFs ready to share. **To download** counts PDFs already in GitHub that are missing locally. **To check in Zotero Storage** counts missing files whose records might have a cloud copy. The preview never downloads those copies.
- Save and keep Zotero open. The plugin uploads existing local PDFs. When a PDF is absent locally and in GitHub, it requests the file from Zotero Storage, checks the file and checksum, saves it locally, uploads it and verifies the copy by reading it back from GitHub. A download-only computer can retrieve a missing file locally. A writable desktop must complete the upload.
- Check **retrieved from Zotero Storage**, **transfers verified on GitHub** and any issues. Select **Sync now** to resume after an interruption. Run **Verify files** and check that a second computer can open the PDFs. Verification downloads matching GitHub files to check them and makes no changes.
- When upgrading from 0.2.0 or 0.3.0, update all desktops first. The first full sync with write access adds paper titles to existing key-only filenames using the same Git blobs. The plugin can still read older shared notes. Once an administrator saves a new note, earlier versions cannot open it.

![A retrieved PDF after readback verification on GitHub](transfer.png)

Normal transfers preserve the original attachments, so existing Zotero Storage usage remains. [The Zotero team explains](https://forums.zotero.org/discussion/92065/storage-full-how-to-remove-uploaded-files) that removing a group’s online files requires deleting their attachment items. Purging personal storage has no effect on a group. Keep the group’s file settings intact. Future eligible PDFs bypass Zotero Storage on desktops where the plugin is active. Unconfigured computers can still upload to Zotero. See [Zotero syncing](https://www.zotero.org/support/sync) and [group storage ownership](https://www.zotero.org/storage).

## Free space for existing group PDFs

**This is optional.** With enough space for the existing files, leave the original attachments in place. Normal sync transfers annotated papers too and keeps their original keys. Replacing an attachment gives the PDF a new key. The citation stays in its collections. Any external links or bookmarks that target the old attachment may stop working.

### Check the group

Before connecting, choose the group in **Settings → GitHub PDFs** and select **Check local PDFs**. This read-only scan works without GitHub credentials. It examines stored PDF attachments outside Trash. It reports the full paper title, an attachment key and specific reasons for each refusal. Click a key to locate its attachment. **Copy report** puts the list on the clipboard, including the old and new keys after a replacement. Reports are kept in memory until closed.

A local pass means no local blocker was detected. The size on disk is the sum of the files checked locally. It cannot establish the group owner’s live quota usage.

| Result | What to do |
| --- | --- |
| Zotero or embedded annotations | Keep the attachment. This protects highlights, comments, drawings and other markup. Ordinary publisher hyperlinks are fine. |
| Attachment note, relation or reference | Keep the original key. A group note, comment or relation mentioning that key is enough to block it. |
| Standalone PDF | A replacement needs a parent paper so the citation and collections can stay intact. |
| Open reader, unsynced changes or file conflict | Close the PDF, finish Zotero sync and resolve any conflict before reviewing again. |
| Additional files or compressed archive | Check the original folder. A one-file replacement could omit supporting material. |
| Missing file, failed inspection, checksum mismatch or unavailable service | Resolve the named issue first. An incomplete check cannot authorize a replacement. |
| No file in Zotero Storage | No old cloud copy was found to remove. Leave the existing attachment as it is. |

### Replace only verified files

1. Back up the library. Enable the plugin on all contributing desktops. Ask everyone to finish Zotero data sync, close the PDFs and pause edits. Have one person run the replacement. The plugin cannot see unsynced edits on another computer or links outside this group.
2. Finish the [initial transfer](#pilot-and-migration) and check that another desktop opens the PDFs. Select **Review replacements**. The plugin checks the latest Zotero group version, Zotero Storage file metadata and a fresh download of each eligible GitHub copy. The review leaves all attachments unchanged.
3. Check one PDF for a pilot, or use **Select eligible**. Nothing is selected initially. Choose **Replace …** and review the group and count before confirming. The plugin repeats the checks, verifies the new paths and PDF bytes, then creates the replacement and moves the original attachment to **group Trash** in a single local transaction per PDF. Blocked papers stay in place. If processing stops, already completed replacements remain.

![Eligible attachments selected after review](review.png)

4. Use **Copy report** to keep the mapping from new to old attachment keys. Run normal Zotero sync on both desktops. Open the **new** attachments on the second desktop and check the paper, its collections and the PDF. If something is wrong, keep the old files and restore the affected original attachment from Trash. This can temporarily leave two attachments under one paper.
5. Once satisfied, permanently remove **only the old attachment items identified in the report** from group Trash, then sync Zotero. Leave unrelated items and parent citations alone. [Zotero continues counting files in Trash against the owner’s quota](https://www.zotero.org/support/kb/storage_quota_and_local_storage). The plugin never empties Trash. Zotero’s own automatic cleanup can still apply.

![Replacement results with new keys, original keys in Trash and blocked papers](replaced.png)

The replacement retains the PDF bytes, filename, attachment title, source URL, access date, tags and parent. Creation history and local reading position can change. Both keys keep paths in GitHub for recovery, sharing the same Git blob. A repository ZIP may contain both paths. Old paths and interrupted attempts can appear as remote files without a matching active record. No GitHub path is removed during replacement.

### Annotated papers

Keeping the original attachment is the safest option. Zotero also supports [exporting a PDF with annotations](https://www.zotero.org/support/kb/annotations_in_database). If a manual migration is essential, try it on a copy first. Clear **Sync automatically every 10 minutes**, export the annotated PDF, attach it as a new stored file to the same citation and use **File → Import Annotations…** in the new PDF reader before the first GitHub upload. Importing can change PDF bytes. Verify all markup, comments and authorship. New attachment and annotation keys cannot preserve old links automatically. A PDF export cannot carry over attachment notes and relations. Keep the original if anything is missing.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| **Unlock and preview** is greyed out | Choose a group instead of **Select your shared library…**. On older versions an empty selection can show “The selected group is unavailable.” |
| No groups listed | Accept the invitation with the account signed in to Zotero and run Zotero sync. The group list refreshes when Zotero adds a group. On older versions reopen Settings. Archived groups are excluded. |
| No plugin update appears | Check the installed version, automatic update settings and compatibility with your Zotero version. Versions through v0.6.0 require a [one-time manual upgrade](#plugin-updates). |
| Shared settings missing | Sync Zotero on the admin’s computer first, then on the teammate’s. Confirm the group ID and look for the tagged standalone note. |
| Cannot unlock | Check the key with the admin. **Enter team key** opens a fresh preview. If a note was edited, duplicated or restored from a backup, resolve that with the admin first. |
| 401 | Replace an expired or revoked token. For app access, use **Sign in again**. |
| 404 or conflict on initial setup | Check the owner, repository name and token’s selected repositories. The default branch needs an initial commit. |
| 403 or 422 | Check Contents write permission, the user’s role and default branch rules. If rate-limited, wait and retry. |
| Missing in all locations | Run Zotero sync and then **Sync now**. If Zotero Storage also lacks the file, ask a contributor with the original PDF to sync it. |
| Checksum mismatch | A failed Zotero download is discarded. If GitHub verification fails, the local file stays intact. Inspect the original, retry and run **Verify files**. |
| Replacement blocked | Click the attachment key to inspect the named paper. See [replacement checks](#check-the-group). |
| Waiting for Zotero data sync | Run normal Zotero sync and then **Sync now**. An older copy of the group cannot rearrange a newer layout. |
| More paths than uploads | The same PDF belongs to several collections. Count unique attachments for transfers. |
| Destination changed or folder conflict | Sync Zotero, then check the current location. If someone changed the repository during preview, go back and preview again. Choose a folder that does not collide with a file or symbolic link. |
| Files waiting for records | Run normal Zotero data sync. A deleted or trashed record can leave its PDF on GitHub. The plugin will not invent a new record. |
| Different contents | Both copies remain intact. Inspect them and attach an intended revision as a new attachment. |
| Interrupted operation | Check access, then use **Sync now**. Previously committed files are detected by key and hash. |
| Renamed repository or changed default branch | Confirm the destination independently before reconnecting. The plugin refuses silent redirects and identity changes. |

## Disconnect or move back to Zotero

Download and verify the full set of PDFs on at least one computer first. Back up the library, then coordinate with the team. **Disconnect**, disabling the plugin, uninstalling it or upgrading to an incompatible Zotero version can restore native PDF uploads and consume the group owner’s quota. Previously downloaded files stay in their normal local Zotero storage folders. Check the native cloud sync on a second desktop before retiring the repository.

Disconnect removes the locally saved sign-in. It leaves the group note and GitHub credentials active. Revoke a retired token on GitHub. To revoke app authorization on GitHub, use [Settings → Applications](https://github.com/settings/apps/authorizations). Uninstalling the app from a repository and revoking a user’s authorization are separate steps. Neither operation erases Git history.
