# Downloads

A download keeps a post on your computer for good: it plays from its own files, even after Instagram stops showing
it. Downloads need [PostShelf Bridge](bridge-extension.md), because the media links come from Instagram.

## Download posts

- In a post's popup, press **Download** (or the `D` key).
- On a tile, press the download button.
- Tick posts in the library and press **Download** in the bulk bar. A message says how many were queued, and how many
  were downloaded or queued already.

Two posts download at a time, in the order you asked for them. A single **Download** goes ahead of a bulk download.
The queue is kept in the library, so it carries on after a restart. A download that was cut off starts again from
the beginning; a half-written file is never taken for a finished one.

## Where the files go

Downloads go to the media folder: `media/` in the project folder by default, or the folder in `IGD_MEDIA_DIR`. With
Docker, they go to the `./media` folder next to `docker-compose.yml` (see [Docker](docker.md)).

Each post gets its own folder, named after its account and its code:

```text
media/
  kitchen_demo/
    C0dEaBc123/
      01.jpg
      02.mp4
      post.json
```

- The photos and videos are numbered `01`, `02`, … in the order Instagram shows them.
- `post.json` describes the post: its link, kind, caption, account, saved date, labels, folders, your note, when it
  was downloaded, and its files. It is written once, when the download ends; labels or notes you change later are not
  written into it.
- A folder without `post.json` is a download that did not finish.

## Status

The download button shows where each post stands: **Queued…**, **Downloading 45%**, **Downloaded · 12.3 MB** (with
**Delete download**), or **Failed: <reason>** (with **Retry**).

- Tiles show a badge for downloaded posts, or the progress.
- The **Downloaded** view in the sidebar lists your downloaded posts.
- The line under the top bar adds how many posts are downloaded and how much space they take.

## Delete a download

**Delete download** asks once more, then removes the post's folder. A download in progress stops first. The post stays
in your library.

If you delete or move a post's folder yourself, the post says **Failed: The downloaded files are missing — download
again** and plays from Instagram again.

If the files cannot be read right now (the disk holding the media folder is unplugged, say), the post stays
downloaded. It plays from Instagram meanwhile, and from its files again once they can be read.

## Free space

The **Downloads** section of Settings shows the media folder, the free space on its disk, the minimum free space to
keep, and what the queue holds.

- The minimum is **5 GB** unless you change it (from 1 to 500 GB). Below it, nothing new starts, and the queue checks
  again every minute.
- While Instagram requests are paused, or PostShelf Bridge is away, posts that need fresh links wait. Posts whose
  links are still good carry on.

## How downloads use Instagram

The files come from Instagram's media servers, without cookies. Instagram itself is asked only when a post's media
links have run out (video links last about a day and a half):

- a single **Download** uses the "while you watch" budget;
- a bulk download uses the background budget.

When a bulk download has used up the background budget, the posts that still need new links wait for it without
holding up the rest. Settings and the post's button say until when. A post Instagram no longer shows fails at once,
without asking Instagram. See [Pace and limits](bridge-extension.md#pace-and-limits).

## Backups

Downloads can take a lot of space, and they cannot always be fetched again: Instagram removes posts. Include the media
folder in your backups. `npm run backup` does. See [Backup and restore](backup-and-restore.md).
