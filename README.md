# GitHub PDFs for Zotero

Keep adding and opening papers in a Zotero group as usual. **Zotero syncs citations, attachment records, notes, tags and annotations. A private GitHub repository stores the PDFs.** Verified downloads go into Zotero’s normal attachment folders for reading, indexing and offline use.

This desktop plugin handles one selected group per profile. Other groups, personal libraries and other file types continue using Zotero’s own sync. It uses GitHub’s REST API directly. You can run it without installing Git, registering a GitHub App or hosting a server.

**[Download the v0.5.0 installer](https://github.com/pcbraemer/zotero-github-pdfs/raw/refs/heads/main/zotero-github-pdfs-0.5.0.xpi)** · [Setup guide](docs/SETUP.md) · [Build from source](docs/DEVELOPMENT.md#reproduce-the-build)

Use a separate private repository for your group’s papers. Keep PDFs, tokens and team keys out of this public project and its issues.

**Preview · Zotero desktop 10.0.x**  
Tested in isolated Zotero 10.0.10 profiles on macOS with simulated GitHub and Zotero Storage services. Live GitHub authorization, writes and Zotero cloud sync still need a small pilot. Install updates manually.

<details>
<summary>Verify the downloaded installer</summary>

The SHA-256 checksum for `zotero-github-pdfs-0.5.0.xpi` is

```text
27a6c6f5d9b3a93e85f0e834fc5be48fe33bbf9e40e3ec8d9200001de1252c5a
```

</details>

## Get started

1. Install the XPI in **Tools → Plugins → gear → Install Plugin From File…**. Sync Zotero and open **Settings → GitHub PDFs**.
2. A [group administrator](docs/SETUP.md#repository-owner) can choose **Set up shared token**, enter a dedicated private repository and a fine-grained token, choose a [storage folder](docs/SETUP.md#storage-folder-and-filenames), preview the transfers and select **Save shared settings**. Zotero syncs one encrypted settings note. Share the generated team key separately.
3. [Teammates](docs/SETUP.md#each-teammate) sync Zotero, choose **Join with team key**, paste the key once, preview and select **Enable sync**. They need no GitHub account in this mode.

Anyone with the note and key can recover the credential and use all its permissions. GitHub [advises against sharing personal access tokens](https://docs.github.com/en/rest/authentication/keeping-your-api-credentials-secure). For individual access, choose [Personal token or GitHub App](docs/SETUP.md#individual-access). The installer contains no group credentials.

Try one test PDF in a disposable group first. Enabling sync covers **all existing and future stored PDFs** in the selected group. Read the [migration steps](docs/SETUP.md#pilot-and-migration) before switching. The plugin uploads local PDFs and retrieves missing ones from Zotero Storage for transfer to GitHub. **Existing Zotero cloud copies still use the owner’s quota.** [Zotero ties them to the group attachment records](https://forums.zotero.org/discussion/92065/storage-full-how-to-remove-uploaded-files). Normal sync preserves these records and their annotations.

## Check existing PDFs before replacing them

Select the group in **Settings → GitHub PDFs → Check local PDFs**. No GitHub account or token is needed for this check. It lists paper titles and reasons for any refusals, including highlights and attachment links. **Copy report** keeps the results available after closing the pane.

After the initial transfer, **Review replacements** also checks Zotero Storage, the current group version and the GitHub copy. Select individual eligible PDFs or **Select eligible**, then review the confirmation. Each replacement gets a new attachment key under the same paper. The old attachment moves to the group Trash. Links to the old key can break.

**Verify the new PDFs on another desktop before permanently removing any originals.** The plugin never empties Trash. Follow the [replacement guide](docs/SETUP.md#free-space-for-existing-group-pdfs) to finish safely.

![Local review naming papers and explaining why they are blocked](docs/local-review.png)

![Setting up a shared token in a test group](docs/setup.png)

## Where PDFs go

Choose a storage folder such as `Literature/Papers` in **Settings → GitHub PDFs**. New repositories mirror the group’s [Zotero collections and subcollections](https://www.zotero.org/support/collections_and_tags) on the default branch. A paper filed in two collections appears in both folders. The plugin uploads the PDF once and uses the same Git blob for both paths.

For example, the same paper in *Education → Learning methods* and *Reading queue* has these two paths. The actual filename includes the full SHA-256 checksum.

```text
Literature/Papers/Education/Learning methods/The science of learning - Z45678-EAP2836J-c64c59bd…658ec5.pdf
Literature/Papers/Reading queue/The science of learning - Z45678-EAP2836J-c64c59bd…658ec5.pdf
```

Unfiled PDFs go directly in the storage folder. Organize papers in Zotero. On the next full sync with write access, GitHub follows collection renames, moves and membership changes. Repository readers can see collection names. Empty collections appear once they contain a PDF.

**Upgrading from 0.3.0 or earlier?** Existing setups keep the single-folder layout. Update every desktop to 0.5.0. As the administrator, select **Change folder → Folder layout → Match Zotero collections → Preview folder**. Review the move, save and run Zotero sync. The team keeps its existing key. [See the folder guide](docs/SETUP.md#changing-the-folder).

## Daily use

Add a PDF to the group normally. Let Zotero sync the attachment record, then check **Settings → GitHub PDFs** on both computers. The plugin checks shortly after attachment or collection changes and every ten minutes while Zotero is running. Opening an uncached attachment also requests the PDF. For an immediate check, select **Sync now**.

- **Verify files** reads local files again and downloads remote copies of matched files for a checksum comparison. It leaves both copies unchanged. Allow for download traffic.
- **Pause auto-sync** stops scheduled checks. Manual sync and downloads requested by opening a PDF remain available.
- **Download only on this computer** disables uploads from that profile. Choose this during setup. It does not change GitHub permissions.
- **Disconnect** forgets the local connection and restores normal Zotero file transfers. Existing local and GitHub files remain. Read the [exit instructions](docs/SETUP.md#disconnect-or-move-back-to-zotero) first.

![Connected state showing a verified upload in the simulator](docs/connected.png)

## Scope and limits

- Zotero desktop only. The Zotero website and native mobile apps do not retrieve PDFs from this repository. Everyone who contributes files needs the plugin enabled on every contributing desktop.
- Stored PDF attachments with the PDF MIME type and a .pdf filename, up to 50 MiB each. Larger, invalid or missing PDFs are reported. The plugin does not fall back to uploading a managed PDF to Zotero when GitHub fails.
- Uploads preserve existing content. Replacing the bytes of an existing attachment produces a conflict. For a revised paper, attach a new file to its record. Reusing the same filename for different attachments is fine.
- Deleting a Zotero record leaves its GitHub paths in place. Replacement paths reuse the same Git blob. Deleting a file on GitHub can cause a desktop to upload it again. Git history retains earlier commits. This is not a deletion or retention management tool.
- Access to the repository is separate from group membership. Anyone who can read the repository can read the PDFs. Keep the repository private and maintain an independent backup. [Rotate credentials](docs/SETUP.md#replace-or-revoke-access) when membership changes.
- This is an independent plugin using internal Zotero APIs. It does not require Group Linked Files. Use only one file-sync plugin for the selected group.

See [setup and troubleshooting](docs/SETUP.md) and [implementation, tests and release checklist](docs/DEVELOPMENT.md).
