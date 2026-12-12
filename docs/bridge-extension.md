# PostShelf Bridge

PostShelf Bridge is an **optional** Chrome extension, in the [`extension/`](../extension) folder of this repository.
It lets PostShelf read your saved posts through your own logged-in Chrome. PostShelf works without it: you can import,
search, organize and triage your export with no extension at all.

With PostShelf Bridge paired, PostShelf can also:

- show a **thumbnail** for every post;
- **play posts in its own player**, private posts included, and mark a post watched when its video ends;
- **sync** posts you saved after your export, in the background;
- **download** posts to keep them on your computer (see [Downloads](downloads.md)).

## Read this first: the risk

> **Use PostShelf Bridge at your own risk.** It reads Instagram through your account, the way Instagram's own website
> does, but it is not an official Instagram API. Automated access may break Instagram's Terms of Use (read them in
> Instagram's Help Center). Instagram may ask you to confirm it is you,
> or challenge, limit or suspend your account. PostShelf is not affiliated with, endorsed by, or connected to
> Instagram or Meta.

PostShelf tries to keep its traffic small and slow (see [Pace and limits](#pace-and-limits)), it stops at once when
Instagram objects, and it never changes anything on your account. That lowers the risk; it does not remove it. If you
are not comfortable with that, do not install the extension. Everything else in PostShelf still works.

## What it can and cannot do

- **It is read-only.** It runs only two kinds of request: a page of your saved posts, and the details of one post. It
  refuses anything else, even if the server asks for it. It never likes, saves, follows, comments, messages or posts.
- **It acts only when PostShelf asks**, one request at a time, at PostShelf's pace. It never decides on its own to
  contact Instagram.
- **It runs each request inside an instagram.com tab**, as Instagram's own website asks for the same data. It uses a tab
  you already have open, or opens one pinned tab in the background the first time it needs one. Leave that tab open;
  if you close it, the extension opens it again when needed.
- **Your Instagram cookies and session never leave Chrome.** PostShelf gets Instagram's answers and your account id
  only, so it can check that Chrome is still logged into the same account.
- **It talks only to PostShelf on `127.0.0.1`**, and only with the pairing code. Its permissions are: storage, running
  a script in Instagram tabs, a one-minute timer to reconnect, and access to `www.instagram.com` and `127.0.0.1`.
  Nothing else.
- **It works only while Chrome is open** and the PostShelf server is running.

The PostShelf server itself never contacts instagram.com. It fetches only images and videos from Instagram's media
servers (`cdninstagram.com`, `fbcdn.net`), without cookies.

## Install it

You need Chrome 116 or newer (or another Chromium browser that loads unpacked extensions; only Chrome is tested).

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Choose **Load unpacked** and pick the `extension` folder of your PostShelf copy.
3. Pin **PostShelf Bridge** from the puzzle-piece menu, so its button stays in the toolbar.

Using Docker? You still need the `extension` folder on your computer: it is in the repository you cloned. The
extension is not part of the Docker image.

## Pair it

1. Start PostShelf and open **Settings**. The **Connect Instagram** section repeats these steps, shows the pairing code
   with **Copy**, and shows the port the extension must use.
2. Click the PostShelf Bridge button in Chrome. Enter the **Dashboard port** (4317 unless you changed it), paste the
   **Pairing code**, and press **Pair**.
3. Its status then reads "Connected · Instagram tab ready", or "Connected · No Instagram tab open" until there is one.
   Settings shows the same: the extension, the Instagram tab, and the Instagram account this library is linked to.

Make sure Chrome is logged into the Instagram account whose saved posts you imported.

After that, the extension reconnects by itself whenever Chrome and PostShelf are both running.

- **Forget** in the extension's popup removes the code.
- **New code** in Settings disconnects the extension at once (it asks first). Paste the new code into the extension.
- The pairing lasts as long as you load the extension from the same folder. Loaded from another folder, Chrome gives it
  a new identity, and you need a new code from Settings.
- The pairing code is shown only to a browser on the computer that runs PostShelf, and only while it is unlocked.

## Watching posts

Click a post to open it:

- **With PostShelf Bridge connected**, the post plays in PostShelf's own player. The server streams the video or photo
  from Instagram's media servers, without cookies and without saving it to disk. Instagram's media links last a day or
  more; when they are about to run out, opening the post asks Instagram for new ones once, which takes a few seconds.
- **A downloaded post** plays from its files, with no Instagram request at all.
- **Otherwise** PostShelf shows Instagram's own embedded player, which your browser loads from instagram.com. It plays
  public posts only, and a line under it says why the PostShelf player is not used (the extension is not connected,
  requests are paused, a limit is used up, and so on).
- A post Instagram no longer shows says **Not available on Instagram**. Each of these has **Open on Instagram**.

## Thumbnails and private posts

The sync gives every post its thumbnail in the background. Before it gets to a post, opening that post asks Instagram
about it, and its thumbnail then appears on its tile. Thumbnails are kept in `data/thumbs/`, one small JPEG per post.

The same answer tells PostShelf whether the account is private, and fills in an empty account or caption. It never
changes what you wrote or organized.

- A post from a private account gets a **Private** badge, and the **Accounts** filter can show private or public
  accounts only.
- A post Instagram no longer shows (deleted, or hidden from you) gets a **Not available on Instagram** badge.

## Sync your saved posts

The **Sync saved posts** section of Settings reads your saved posts from Instagram in the background, 50 at a time,
newest saved first. Every post gets its thumbnail and details, and posts you saved after your export join the library.

- **Start** turns the sync on. The first pass reads all your saved posts. For a large library this takes hours (about
  3 to 5 hours for tens of thousands of posts), and it runs only while PostShelf and Chrome are open. It keeps its place
  after every page, so it carries on after a restart.
- After the first pass, the sync only looks for new saves: when the extension connects and the last look is more than
  6 hours old, or when you press **Sync now**. Such a run ends after two pages with nothing new.
- **Stop** turns it off; **Start** carries on from where it was.
- It uses the background budget only, so it waits while you are watching posts.
- The sync never changes what you wrote or organized. It never brings back a post you put in the Trash.

## Pace and limits

PostShelf paces every request to Instagram and caps how many it sends:

| | Gap between requests | Limits |
| --- | --- | --- |
| **While you watch** (opening posts, a single download) | 3 to 5 seconds | 600 a day |
| **In the background** (the sync, bulk downloads) | 6 to 12 seconds | 300 an hour, 1,500 a day |

Only one request runs at a time. These values are fixed in the code
([`server/src/instagram/limits.ts`](../server/src/instagram/limits.ts)); they are not settings.

## Instagram activity

The **Instagram activity** section of Settings shows what PostShelf asks Instagram:

- **Instagram requests**: a switch that pauses every request to Instagram, and resumes them. While paused, a bar at the
  top of every page says so, with **Resume**.
- **When Instagram objects**: when Instagram wants to check your account, Chrome is logged into another account or
  logged out, or Instagram asked to slow down three times in a row, PostShelf stops every request and the bar turns
  red with the reason. Fix it (for example, finish Instagram's check in Chrome), then press **Resume**. Nothing is
  retried until you do, even after a restart.
- Today's use of each limit, and when a used-up limit resets.
- **Test connection** asks Instagram for one page of your saved posts and says how many came back. **Details** shows
  what was learned about the answer's shape (field names, counts, how long media links last), never your captions,
  links or account names.
- **Recent requests**: the latest requests, with their time, kind and outcome. The log keeps no addresses, headers or
  contents.

## Remove it

Open `chrome://extensions` and remove PostShelf Bridge. Close the pinned Instagram tab if you like. In PostShelf, press
**New code** in Settings so the old code no longer works. Your library, thumbnails and downloads stay.
