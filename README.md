# GitHub PDFs for Zotero

Keep adding and opening papers in a Zotero group as usual. **Zotero syncs citations, attachment records, notes, tags and annotations. A private GitHub repository stores the PDFs.** Verified downloads go into Zotero’s normal attachment folders for reading, indexing and offline use.

This desktop plugin handles one selected group per profile. Other groups, personal libraries and other file types continue using Zotero’s own sync. It uses GitHub’s REST API directly. You can run it without installing Git, registering a GitHub App or hosting a server.

**[Download the v0.7.0 installer](https://github.com/pcbraemer/zotero-github-pdfs/releases/download/v0.7.0/zotero-github-pdfs-0.7.0.xpi)** · [Token setup](#create-a-github-token) · [Join a group](#join-with-a-team-key) · [Setup guide](docs/SETUP.md) · [Build from source](docs/DEVELOPMENT.md#reproduce-the-build)

Use a separate private repository for your group’s papers. Keep PDFs, tokens and team keys out of this public project and its issues.

**Upgrading from v0.6.0 or earlier?** On each desktop, install the `.xpi` once over the existing plugin using **Tools → Plugins → gear → Install Plugin From File…**. Leave the plugin installed and connected. You can keep your token, team key and folder settings.

**Automatic updates on Zotero 10.0.x** start with v0.7.0. With **Update Plugins Automatically** enabled, Zotero checks for compatible stable releases about once a day. Choose **Tools → Plugins → gear → Check for Updates** to check sooner. Zotero reads `updates.json` itself. You only need the `.xpi`. [How updates work](docs/SETUP.md#plugin-updates)

<details>
<summary>Verify the downloaded installer</summary>

The SHA-256 checksum for `zotero-github-pdfs-0.7.0.xpi` is

```text
01bdfdc4b2dad6e640eae312c33b16cf463244369e161e0f0d1ecd5c6c20a663
```

</details>

## Get started

Download the `.xpi` file. In Zotero, open **Tools → Plugins → gear → Install Plugin From File…** and select it. Run Zotero sync, open **Settings → GitHub PDFs** and select your group. **Try one test PDF in a disposable group first.** Enabling sync covers every eligible PDF in the group, including existing papers outside the selected collection.

| Your situation | Choose under **Access** | What you need |
| --- | --- | --- |
| A group admin sent you a team key | [Join with team key](#join-with-a-team-key) | Just the key and your Zotero group membership. Skip GitHub setup. |
| You want to use your own GitHub identity | [Personal token](#create-a-github-token) | Your own access to the private repository and a token that stays on your computer. |
| You administer the group and teammates have no GitHub accounts | [Set up shared token](#create-a-github-token) | One fine-grained token for the private repository and a secure way to send the team key. |

GitHub [advises against sharing personal access tokens](https://docs.github.com/en/rest/authentication/keeping-your-api-credentials-secure). Prefer individual credentials when possible. In shared mode, **anyone with the encrypted Zotero note and the team key can recover the token and use all its permissions**, even a read-only group member. GitHub attributes those requests to the token owner.

### Join with a team key

1. Accept the Zotero group invitation. After the admin has synced the shared settings, sync Zotero on your computer.
2. Open **Settings → GitHub PDFs**. Under **Zotero group**, choose the shared library by name. Next to **Access**, select **Join with team key** and paste the key beginning with `zpdf1_` into **Team key**. You can skip creating a GitHub account or token.
3. Choose **Unlock and preview**, check the group, repository and folder, then select **Enable sync**. Open the test PDF. **Download only on this computer** stops local uploads but leaves the shared token’s permissions unchanged.

<details>
<summary>See where to paste the team key in Zotero</summary>

![Joining a test group through the Team key field](docs/join.png)

</details>

### Switch from personal to shared access

1. As a group admin, sync Zotero. Under **Settings → GitHub PDFs → Shared library settings**, select **Switch to shared token…**. The plugin checks your saved fine-grained token without asking you to paste it again.
2. Check the repository and [review the token’s permissions](https://github.com/settings/personal-access-tokens). Limit it to the private PDF repository. Anyone with the team key and encrypted note can use every permission. **Back** keeps your connection personal.
3. Select **Save shared settings**, run Zotero sync, then choose **Show team key**. Send the key privately to each teammate. Your PDFs, folder layout, automatic sync setting and local download-only choice stay in place.

Classic tokens cannot be shared. Use **Replace token…** to save a [fine-grained token](#create-a-github-token) first. [See the switch screens and recovery steps](docs/SETUP.md#switch-an-existing-personal-token).

### Create a GitHub token

1. **Prepare the storage repository.** The owner [creates a private repository](https://github.com/new) for this group, for example `study-papers`. Turn on **Add a README** so the default branch exists. Use a fresh repository that allows direct commits. If the team already has one, use that same repository. The plugin rejects public repositories and forks.
2. **Open the token form.** In Zotero choose **Personal token** or, as the group owner or administrator, **Set up shared token**. In **Private repository**, enter `your-username/study-papers` using the actual owner and repository name. Omit the URL and folder path. For a personal download-only token, tick **Download only on this computer** now. Click **Create token on GitHub**.
3. **Check the GitHub account.** Sign in to the account that owns the repository or has the required organization access. You can also [open the form directly](https://github.com/settings/personal-access-tokens/new) via **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**. Shared mode rejects classic tokens.
4. **Review the fields below.** The plugin suggests a name, owner, expiration and Contents permission. You must still select the specific repository yourself.

| GitHub field | What to select |
| --- | --- |
| **Token name** | A recognizable name such as `Zotero PDFs – study group`. |
| **Expiration** | The plugin suggests 30 days. Choose a short lifetime and record the renewal date. |
| **Resource owner** | The account or organization before the slash in `owner/study-papers`. |
| **Repository access** | Choose **Only select repositories**, then select **only** `study-papers` in the dropdown. Leave the public plugin repository out. |
| **Permissions → Repository permissions → Contents** | Use **Add permissions** if needed. Choose **Read and write** for uploads and folder moves, or **Read-only** for personal download-only access. |
| **Metadata** | Keep the automatic read access. Leave all other optional repository, organization and account permissions off. |

5. **Generate and copy the token.** Check the selected repository and permissions again, click **Generate token** and copy the entire value beginning with `github_pat_` before leaving GitHub. Paste it only into the plugin’s token field. Keep it out of notes, issues, screenshots and messages. If GitHub shows **Pending**, wait for the organization to approve access.
6. **Check before syncing.** Choose a [storage folder](docs/SETUP.md#storage-folder-and-filenames) and click **Check access and preview**. Confirm the group, repository, branch, folder and file counts. Preview checks read access without uploading. It cannot prove write access or detect excess token permissions.

![Zotero settings showing the private repository, Create token on GitHub button and masked token field for a test group](docs/setup.png)

### Finish setup and test

- **Personal access** — Select **Enable sync**. Each contributor sets up their own access. If the owner or repository is missing from the token form, check the signed-in account. [GitHub limits fine-grained tokens for outside collaborators](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens#fine-grained-personal-access-tokens-limitations). The [GitHub App option](docs/SETUP.md#optional-github-app) supports individual sign-ins.
- **Shared access** — Select **Save shared settings** and run Zotero sync. The plugin encrypts the token and destination in a group note. Under **Shared library settings**, select **Show team key** and send the key privately through a separate secure channel. Keep the key out of Zotero and GitHub. Teammates can now [join with their key](#join-with-a-team-key).
- **Verify** — Saving starts transfers. Check that the test PDF appears in the private repository, run **Verify files** and open it on a second desktop. If preview works but upload fails, check **Contents → Read and write**, branch rules and Zotero file-editing rights. [Troubleshoot access errors](docs/SETUP.md#troubleshooting).

Before expiry, create a fresh token for the same repository. Choose **Replace token…** for personal access or **Manage access → Replace token…** for shared access. Sync Zotero so teammates receive the update with their existing key. Revoke the old token in [GitHub token settings](https://github.com/settings/personal-access-tokens). If someone leaves or a secret leaks, revoke the token immediately and follow [Replace token and key](docs/SETUP.md#replace-or-revoke-access).

## Check existing PDFs before replacing them

Read the [migration steps](docs/SETUP.md#pilot-and-migration) before switching. The plugin uploads local PDFs and retrieves missing ones from Zotero Storage for transfer to GitHub. **Existing Zotero cloud copies still use the owner’s quota.** [Zotero ties them to the group attachment records](https://forums.zotero.org/discussion/92065/storage-full-how-to-remove-uploaded-files). Normal sync preserves these records and their annotations.

Select the group in **Settings → GitHub PDFs → Check local PDFs**. No GitHub account or token is needed for this check. It lists paper titles and reasons for any refusals, including highlights and attachment links. **Copy report** keeps the results available after closing the pane.

After the initial transfer, **Review replacements** also checks Zotero Storage, the current group version and the GitHub copy. Select individual eligible PDFs or **Select eligible**, then review the confirmation. Each replacement gets a new attachment key under the same paper. The old attachment moves to the group Trash. Links to the old key can break.

**Verify the new PDFs on another desktop before permanently removing any originals.** The plugin never empties Trash. Follow the [replacement guide](docs/SETUP.md#free-space-for-existing-group-pdfs) to finish safely.

![Local review naming papers and explaining why they are blocked](docs/local-review.png)

## Where PDFs go

Choose a storage folder such as `Literature/Papers` in **Settings → GitHub PDFs**. New repositories mirror the group’s [Zotero collections and subcollections](https://www.zotero.org/support/collections_and_tags) on the default branch. A paper filed in two collections appears in both folders. The plugin uploads the PDF once and uses the same Git blob for both paths.

For example, the same paper in *Education → Learning methods* and *Reading queue* has these two paths. The actual filename includes the full SHA-256 checksum.

```text
Literature/Papers/Education/Learning methods/The science of learning - Z45678-EAP2836J-c64c59bd…658ec5.pdf
Literature/Papers/Reading queue/The science of learning - Z45678-EAP2836J-c64c59bd…658ec5.pdf
```

Unfiled PDFs go directly in the storage folder. Organize papers in Zotero. On the next full sync with write access, GitHub follows collection renames, moves and membership changes. Repository readers can see collection names. Empty collections appear once they contain a PDF.

**Upgrading from 0.3.0 or earlier?** Existing setups keep the single-folder layout. Update every desktop to the latest version. As the administrator, select **Change folder → Folder layout → Match Zotero collections → Preview folder**. Review the move, save and run Zotero sync. The team keeps its existing key. [See the folder guide](docs/SETUP.md#changing-the-folder).

## Daily use

Add a PDF to the group normally. Let Zotero sync the attachment record, then check **Settings → GitHub PDFs** on both computers. The plugin checks shortly after attachment or collection changes and every ten minutes while Zotero is running. Opening an uncached attachment also requests the PDF. For an immediate check, select **Sync now**.

- **Verify files** reads local files again and downloads remote copies of matched files for a checksum comparison. It leaves both copies unchanged. Allow for download traffic.
- Clear **Sync automatically every 10 minutes** to pause scheduled checks. You can still sync manually and open uncached PDFs.
- **Download only on this computer** disables uploads from that profile. Choose this during setup. It does not change GitHub permissions.
- **Disconnect** forgets the local connection and restores normal Zotero file transfers. Existing local and GitHub files remain. Read the [exit instructions](docs/SETUP.md#disconnect-or-move-back-to-zotero) first.

![Zotero settings showing the private repository, PDF sync, team access and storage review](docs/connected.png)

## Scope and limits

- Zotero desktop only. The Zotero website and native mobile apps do not retrieve PDFs from this repository. Everyone who contributes files needs the plugin enabled on every contributing desktop.
- Stored PDF attachments with the PDF MIME type and a .pdf filename, up to 50 MiB each. Larger, invalid or missing PDFs are reported. The plugin does not fall back to uploading a managed PDF to Zotero when GitHub fails.
- Uploads preserve existing content. Replacing the bytes of an existing attachment produces a conflict. For a revised paper, attach a new file to its record. Reusing the same filename for different attachments is fine.
- Deleting a Zotero record leaves its GitHub paths in place. Replacement paths reuse the same Git blob. Deleting a file on GitHub can cause a desktop to upload it again. Git history retains earlier commits. This is not a deletion or retention management tool.
- Access to the repository is separate from group membership. Anyone who can read the repository can read the PDFs. Keep the repository private and maintain an independent backup. [Rotate credentials](docs/SETUP.md#replace-or-revoke-access) when membership changes.
- This is an independent plugin using internal Zotero APIs. It does not require Group Linked Files. Use only one file-sync plugin for the selected group.

See [setup and troubleshooting](docs/SETUP.md) and [implementation, tests and release checklist](docs/DEVELOPMENT.md).
