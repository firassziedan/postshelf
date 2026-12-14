# Security

PostShelf is built for one person on one computer. This page explains how it protects your library, and where those
protections end.

For reporting a vulnerability, see [SECURITY.md](../SECURITY.md).

## The trust model: loopback only

- The server listens on `127.0.0.1` only, so other devices on your network cannot reach it. (Phone access is the one
  exception, and it is off unless you turn it on. See [below](#phone-access-over-your-network).)
- A request counts as "from this computer" only when its connection comes from a loopback address (`127.0.0.1` or
  `::1`). Setting a password, unlocking, and pairing PostShelf Bridge work only from this computer.
- The server checks every request's `Host` header against its own address (`127.0.0.1:<port>` or `localhost:<port>`).
  That defeats DNS rebinding: a web page whose domain points to `127.0.0.1` still arrives with its own name.
- Other websites you have open cannot use the API: the server refuses requests the browser marks as cross-site,
  requires a custom header on every change (which other sites cannot send), checks the `Origin`, and forbids being
  shown inside another site's frame.

**Never expose PostShelf to the internet**, not with port forwarding, tunnels or a reverse proxy, even with the
password lock on. It is built for your own computer, and plain http.

These guarantees describe `npm start`, `npm run start:lan`, and Docker as shipped. `npm run dev` is for development
only.

### In Docker

Inside the container, a small relay ([`docker/entrypoint.mjs`](../docker/entrypoint.mjs)) passes each connection to the
server from the container's own loopback. So the server treats whatever reaches the container as "this computer".
That is why the Compose file publishes the port on `127.0.0.1` only. **Do not publish it on all interfaces**
(`-p 4317:...` or `0.0.0.0`): every device on your network would then be trusted as your own computer, including to set
the password and pair the extension. The relay accepts connections only from the container's Docker gateway, so other
containers on the same Docker network cannot reach the server directly. See [Docker](docker.md#lan-access).

## Password lock

PostShelf can ask for a password. Turn it on in **Settings → Password lock** with **Require a password**. Choose a
password of at least 15 characters; a short phrase is easiest to remember. Any language works, and pasting is fine.
The browser you turn it on in stays unlocked; every other browser asks for the password.

![The lock screen](screenshots/lock-screen.png)

**What it protects.** Your library, from anyone who can reach the server or this browser without the password: another
person at this computer, another user account on it (the server's port on `127.0.0.1` is open to every account), and
web pages.

**What it does not protect.** The files on disk, from software running as your own user account. Use full-disk
encryption (FileVault on macOS, BitLocker on Windows, LUKS on Linux) to protect the disk when the computer is off. On
macOS, Settings shows whether FileVault is on. And if you let your browser save the password, anyone using that
browser can unlock PostShelf with it.

While the lock is on:

- **Lock after** sets when a browser locks by itself: **30 minutes idle** (the default), **8 hours idle**, or **30 days
  on this browser**. The first two also lock when the browser closes (unless it restores your last session), and after
  12 hours at most. Idle means you: typing, clicking, scrolling, touching or a playing video count, background refreshes
  do not.
- **Lock** in the sidebar (**Lock now** in Settings) locks every tab of PostShelf in this browser at once.
- **Locking forgets what the page held**: the library, any open post and the messages on screen. Thumbnails and videos
  need the password too, and the browser keeps no copy of them while the lock is on.
- **Wrong passwords**: after 5 wrong tries in a row, each further try waits, from 30 seconds doubling up to 15 minutes.
  Restarting the server does not reset the wait.
- **PostShelf Bridge** keeps syncing while PostShelf is locked.
- **Change password** asks for the current one and locks every other browser. Turning the lock off asks for the
  password too.
- **Browser history** is not cleared by the lock. Posts open by their number in the library, so PostShelf's own pages
  add no Instagram post codes to it, but your searches and views are there.

### Forgot the password?

Stop PostShelf, then run this in the project folder:

```bash
npm run password:reset
```

It turns the lock off, removes passkeys and ends every session. Then open Settings to set a new password. This gives
nothing away: anyone who can run commands as your user account can already read the library's files.

With Docker, stop the container first, then run the reset in a one-off container on the same volumes. See
[Docker](docker.md#reset-a-forgotten-password).

## Passkeys

Passkeys let you unlock with your device's built-in authenticator (Touch ID on a Mac) instead of typing the password.

1. In **Settings → Password lock**, press **Add a passkey**.
2. Enter your password, then confirm with your fingerprint or device PIN.
3. The lock screen then shows **Unlock with passkey**.

Things to know:

- **Use `http://localhost:4317`.** Browsers do not allow passkeys at an IP address, so passkeys work at `localhost`, not
  at `127.0.0.1`. At `127.0.0.1` the same button opens the page at `localhost` first.
- The password keeps working, and adding a passkey always needs it.
- Settings lists your passkeys with when each was last used, and removes them one by one.
- Changing the password, turning the lock off, or `npm run password:reset` removes all passkeys.
- Passkeys work on the computer running PostShelf only, like the password.

Passkeys use the browser's standard WebAuthn API and were built for Touch ID in Chrome and Safari on macOS. The
automated tests use a software authenticator. Other authenticators (Windows Hello, a security key) may work, but are
untested.

## Phone access over your network

You can open PostShelf on a phone or tablet on the same Wi-Fi. It is **off by default** and **macOS only**: it
recognizes your Wi-Fi and Ethernet network by macOS's interface names. It does not work in Docker.

Stop the server, then start it with:

```bash
npm run start:lan
```

It prints the addresses to open on the phone, such as `http://Your-Computer.local:4317`. macOS may ask once whether
`node` may accept incoming connections: allow it.

![PostShelf on a phone](screenshots/mobile.png)

**It is plain http, so read this first:**

- **While the password lock is off, anyone on the same network can open PostShelf and read and change your whole
  library.** Use phone access only on a network you trust, like your home Wi-Fi, never on public Wi-Fi.
- **While the lock is on, only this computer can open PostShelf.** A phone shows the lock screen. Passwords are never
  typed or sent over the network: unlocking and changing the lock work only on this computer, at
  `http://127.0.0.1:4317`. Turning the lock on also ends anything a phone has open. So turning the lock on is how you
  shut every other device out.
- **Only your computer's own Wi-Fi or Ethernet network gets an answer.** Anything that reaches it another way (the
  internet, a VPN, a virtual machine) is refused before it is read.
- **PostShelf Bridge and its pairing code stay on this computer.** Its socket at `/api/bridge` is the only
  WebSocket PostShelf accepts, and only from this computer; a WebSocket request to any other address is refused
  before it is opened.
- **The phone's browser keeps nothing**, so thumbnails load anew each time.
- While the lock is off, Settings says that phone access is on.

## Files on disk

The server and the scripts create files that only your user account can read, and each time they start they make the
data folder and the library's files readable only by you. Once per library, the server does the same for the
thumbnails, the default `media/` folder and the post folders it downloaded. A media folder you chose with
`IGD_MEDIA_DIR` is left as it is, apart from the post folders PostShelf made in it.

This relies on POSIX file permissions. On Windows, file permissions work differently, and this step has not been
tested there.

## What leaves your computer

- **Your library never does.** There is no account, no cloud, no analytics and no telemetry.
- **The PostShelf server** fetches thumbnails, photos and videos from Instagram's media servers (`cdninstagram.com`,
  `fbcdn.net`), without cookies. It never contacts instagram.com itself.
- **PostShelf Bridge**, if you install it, sends requests to instagram.com from your Chrome, when PostShelf asks. See
  [PostShelf Bridge](bridge-extension.md).
- **Your browser** loads Instagram's embedded player from instagram.com when you open a post that PostShelf cannot play
  itself (the extension is not connected, say).
