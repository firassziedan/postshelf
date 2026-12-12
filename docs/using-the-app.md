# Using the app

A tour of the library: browsing, search, organizing, bulk edits, triage, profiles, and the Trash.

![The library as a grid](screenshots/library-grid.png)

## The library

The sidebar lists the library's views, each with its count:

| View | Shows |
| --- | --- |
| **Unwatched** | Posts you have not marked watched yet. This is where you start. |
| **Watched** | Posts you marked watched. |
| **All** | Every post, watched or not. |
| **Downloaded** | Posts you [downloaded](downloads.md) to keep. |
| **Removed from Instagram** | Posts a newer export no longer had (see [Importing](importing.md#importing-a-newer-export)). They leave Unwatched, but Watched, All, labels and folders still show them. |
| **Trash** | Posts you put in the Trash. Every other view leaves them out. |

Below the views come your **Folders**, **Labels** and **Profiles**. Each one is a filter on the library. The
**Import** and **Settings** pages are at the bottom.

### Grid or list

Switch between **Grid** and **List** with the two layout buttons in the top bar. The grid shows thumbnails; the list shows a row per post with its
account, caption, labels, folders, saved date and a watched toggle. Both scroll smoothly through tens of thousands of posts, because only what is on screen is
loaded.

![The library as a list](screenshots/library-list.png)

Without [PostShelf Bridge](bridge-extension.md), a post has no thumbnail yet, so it shows as a coloured tile with its
caption.

### Sort and group

Open **Sort & group**:

- **Sort by**: Newest saved (the default), Oldest saved, or Account A–Z.
- **Group by**: None, Saved (day, week, month or year), Posted (month or year), Account, Type, Watched, or Status.
  Groups have headers you can collapse.

### Filters

Open **Filters** to narrow the view by:

- **Type**: Reels, Posts or IGTV.
- **Accounts**: Any, Private or Public. Privacy is known only for posts Instagram has been asked about (through
  PostShelf Bridge); the others show only under Any.
- **Saved between**: a date range.

A label, a folder or an account is chosen from the sidebar (or the Profiles page). Every filter in effect shows as a
chip under the top bar, with its own ✕ and **Clear all**.

The current view, search, filters, sort and grouping are all in the page's address, so you can bookmark a view or
use Back and Forward.

## Search

The search box at the top searches captions, account usernames and names, hashtags, and your own notes. Press `/` to
jump to it.

- Type words to find posts that contain all of them. Words of three or more letters match anywhere inside a word;
  shorter ones match the start of a word.
- `@account` limits results to that account. `#hashtag` limits them to posts with that hashtag.
- Search ignores case and accents.

### Arabic and right-to-left text

Search is built to work well with Arabic:

- Diacritics (harakat) and tatweel (ـ) are ignored, so `مُحَمَّد` finds `محمد`.
- The alef forms (أ إ آ ا) match each other, `ة` matches `ه`, and `ى` matches `ي`.
- Invisible direction marks that Arabic keyboards insert are ignored, also before `@` and `#`.

Captions, names, notes, labels and folders are shown in their own direction, so Arabic and English mix correctly on
the same screen. The keyboard shortcuts also work on an Arabic (or any other) keyboard layout, by the key's place on
the keyboard.

![Searching in Arabic](screenshots/search-arabic.png)

## Opening a post

Click a post to open it. It plays on the left, and its details are on the right: caption, account, dates, watched,
labels, folders and your note.

![A post's details](screenshots/post-details.png)

How a post plays depends on PostShelf Bridge. With it connected, posts play in PostShelf's own player, private posts
included. Without it, PostShelf shows Instagram's own embedded player, which your browser loads from instagram.com and
which plays public posts only. A downloaded post always plays from its files on your computer. See
[PostShelf Bridge](bridge-extension.md#watching-posts).

The popup steps through the list it was opened from, in that list's order. Keys (the **?** button in the popup's
header lists them):

| Key | Does |
| --- | --- |
| `←` `→` | Previous / next post |
| `Shift`+`←` `Shift`+`→` | Previous / next item of a carousel |
| `W` | Mark the post watched, or not watched |
| `D` | Download the post |
| `L` / `F` | Open the label / folder picker |
| `N` | Jump to the note |
| `O` | Open the post on Instagram in a new tab |
| `Esc` | Close the popup (a note you were typing is saved first) |

The keys do nothing while you type in the note or while a picker is open. They also do not work while keyboard focus
is inside Instagram's embedded player: press `Tab` to move out of it, or click elsewhere.

## Watched

Mark a post watched with **W**, the button in its popup, or in bulk. With PostShelf Bridge connected, a video played to
its end marks the post watched too (for a carousel, its last video). Nothing ever marks a post *not* watched for you.

### Working through a list

A list keeps its posts while you work through it. A post you mark watched in Unwatched (or take out of the label or
folder you are looking at) stays in its place, dimmed, and the count stays as it was. Change the view or a filter, or
reload the page, to see the list as it is now.

## Notes

Each post has a note field. Notes save as you type and are included in search.

If a save fails (the server was stopped, say), the text is kept in your browser and the popup shows "Not saved" with
**Retry**. When the app opens again, it checks any kept notes with the server and tells you which posts still need
saving. While the [password lock](security.md#password-lock) is on, an unsaved note is kept only in the open page,
never in the browser's storage.

## Labels and folders

Both group posts, and a post can have any number of each.

- **Labels** have a name and a colour. Use them for topics, moods or anything you like.
- **Folders** have a name and an optional emoji. Use them for collections, such as recipes to try.

Create them from the sidebar, or from the label or folder picker in a post. The **⋯** button next to each one in the
sidebar renames it, changes its colour or emoji, or deletes it (after asking). Deleting a label or folder never
deletes posts.

Click a label or folder in the sidebar to see its posts.

## Bulk edit

Tick posts to act on many at once:

- In the **list**, use the checkbox on each row. The checkbox in the header selects every post in the view, including
  posts not loaded yet.
- In the **grid**, tick a tile with its checkbox. Once anything is ticked, clicking a tile ticks it too, and a bar
  appears at the bottom with a "select all" box.
- `Shift`+click ticks a range.
- **Clear** unticks everything. In the grid, `Esc` does too.

Then choose an action: **Mark watched**, **Mark unwatched**, **Add label**, **Remove label**, **Add to folder**,
**Remove from folder**, **Download**, or **Move to Trash** (in the Trash: **Restore**). Actions that would touch many
posts ask first. A message then says how many posts changed.

## Triage

Triage takes the list on screen and walks through it one post at a time, by keyboard. It is the fastest way to clear
a backlog of saved posts.

Press **Triage** in the top bar. It uses the current view, filters and sort, so a folder or label works as a playlist:
open it, then press Triage.

![Triage mode](screenshots/triage.png)

The post plays on the left, its details, labels, folders and note are on the right, and the next eight posts are in a
strip at the bottom (click one to jump to it). The header names the list and shows your place, for example
`123 of 2,300`. The **?** button lists the keys. They are the same keys as in the post popup, and `Esc` returns to the
library.

- Stepping past a post without marking it leaves it unwatched. Skipping is not a state of its own.
- **Triage remembers where you stopped**, for each combination of view, filters and sort. Next time it offers
  **Resume** or **Start from top**. If the post you stopped at has left the list since, it resumes at the next one
  still there.
- **The next posts are prepared while you watch**, so stepping on starts at once.
- An empty list says **Nothing to triage in this view.**

## Profiles

The **Profiles** page shows every account you saved at least 3 posts from, as cards. Search them by name, and sort by
**Most saved** or **A–Z**. A card opens that account's posts in the library. The sidebar's Profiles section lists your
top accounts too.

![The Profiles page](screenshots/profiles.png)

## Trash

Use **Move to Trash** in the bulk bar to hide posts you do not want to see again. Trashed posts leave every view but
**Trash**, and the counts. To bring them back, open **Trash**, tick them and choose **Restore**.

Nothing in the Trash is ever deleted from the database. That is on purpose: a later import or sync never brings a
trashed post back, because PostShelf still knows you trashed it.

## On a phone

The app adapts to small screens: the sidebar becomes a drawer, filters open in a sheet, and the post viewer is made
for touch, with swiping through carousels. To open PostShelf on a phone, see
[Phone access](security.md#phone-access-over-your-network).

![PostShelf on a phone](screenshots/mobile.png)
