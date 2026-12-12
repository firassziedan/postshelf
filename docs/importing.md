# Importing your saved posts

PostShelf builds your library from the data export Instagram gives you. This page covers getting the export, the two
ways to import it, and what happens when you import a newer export later.

## Get the export

1. In Instagram, open **Accounts Center** → **Your information and permissions** → **Download your information**.
   (Instagram renames these menus from time to time; look for "Download your information".)
2. Request a download to your device in **JSON** format. The HTML format will not work.
3. Download the ZIP when Instagram emails you.

Inside the ZIP, your saved posts are in `saved_posts.json`. A large export may split them into numbered parts such as
`saved_posts_1.json`. PostShelf reads the current export format and an older one that Instagram used before.

Files that are not a saved-posts export (for example `liked_posts.json`) are refused with a message, and nothing is
staged.

## Import on the Import page

The server must be running.

1. Open **Import** in the sidebar.
2. Drop the ZIP on the page, or one or more `saved_posts*.json` files. A ZIP is opened in your browser, and only the
   saved-posts files inside it are uploaded.
3. Read the preview, then choose **Import** or **Discard**.

Limits: up to 10 files at once, and up to 2 GB per file.

![The Import page with the drop zone and the import history](screenshots/import.png)

## Import from the terminal

The terminal import reads plain JSON only, so unzip the export first. Stop the server, then run:

```bash
npm run import -- ~/Downloads/instagram-export/saved_posts.json
```

You can pass several files (for example every `saved_posts_*.json` part). It prints a one-line summary and asks
`Commit? [y/N]`. Add `--yes` to skip the question.

The terminal import uses the same library as the server: set `IGD_DATA_DIR` if your server uses another data folder.
If the server is running and the library needs a database upgrade, the import stops and asks you to stop the server
first. Stopping the server before a terminal import is always the safe choice.

With Docker, use the Import page.

## The preview

Every import is staged first and shows a preview before anything changes:

- how many items the file holds, and how many could not be read or appear twice;
- how many posts are **new**, and how many are **already in your library**;
- how many will be **marked "Removed from Instagram"**, and how many will be **restored**;
- how many saved dates will be fixed (see [Posts found by the sync](#posts-found-by-the-sync)).

**Discard** leaves your library exactly as it was. Only one preview waits at a time: uploading another file (on the
page or from the terminal) replaces a preview you have not decided on yet.

## Importing a newer export

Request a fresh export whenever you like and import it the same way. PostShelf merges it with what you have.

- **An import never changes what you added.** Watched state, notes, labels and folders stay as they are.
- **New posts are added.**
- **Posts missing from the newer export are marked "Removed from Instagram"**, but only when the file is complete
  enough to trust. The file must hold at least half of the posts in your library (not already marked removed) that
  were saved up to the file's newest post. Below that, nothing is marked. The preview warns you when more than 5% of
  your library would be marked. Read it before you choose Import; Discard is always safe.
- **An older file that is complete up to its date marks nothing**, because posts saved after its newest post are left
  alone.
- **A removed post that appears in a later export is restored.**
- The very first import has nothing to compare against, so it marks nothing.

A post marked removed leaves **Unwatched** (and its count). Find it under **Removed from Instagram** in the sidebar.
Watched, All, labels and folders still show it.

## Posts found by the sync

If you use [PostShelf Bridge](bridge-extension.md), its sync adds posts you saved after your export. Instagram's feed
does not say when you saved a post, so a synced post gets the time it was found as its saved date. Import an export
later, and those posts get their real saved date from the export instead (the preview counts them). A post that came
from an export keeps the date it came with.

## Safety

- Before an import that changes something, PostShelf copies the library to `data/backups/`. The newest 10 copies are
  kept. An import that changes nothing takes no copy. See [Backup and restore](backup-and-restore.md).
- The **Import history** on the Import page lists past imports. An import that was staged but never committed shows
  as "Not imported yet"; choose **Discard** on it.

## Speed

Imports are fast: a large export with tens of thousands of posts takes well under a couple of minutes on a modern
laptop.
