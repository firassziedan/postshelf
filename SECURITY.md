# Security policy

PostShelf holds a private record of what someone saved, watched and wrote about. Security reports are taken seriously.

## Supported versions

Only the latest release on the `main` branch receives security fixes.

## Reporting a vulnerability

**Please do not report security issues in public issues, discussions or pull requests.**

Report them privately through GitHub's security advisories:

1. Open the repository's **Security** tab.
2. Choose **Report a vulnerability**.
3. Describe the issue, the steps to reproduce it, and its impact.

If private reporting is not available on the repository, open a public issue that asks for a private contact, without
any details of the vulnerability.

What to expect:

- an acknowledgement, which the maintainers aim to send within a week;
- an assessment, and a plan or a fix, as soon as the issue is understood;
- credit in the advisory and the changelog, if you want it.

Please give a reasonable time to fix the issue before you disclose it publicly.

## Scope

PostShelf is designed to run on one person's computer, reachable from that computer only. See
[docs/security.md](docs/security.md) for the full trust model.

**In scope**, for example:

- another website in the user's browser reading or changing the library (CSRF, DNS rebinding, missing checks on
  `Host`, `Origin` or `Sec-Fetch-Site`, clickjacking);
- getting past the password lock or a passkey, or reaching the library while it is locked;
- another device on the network reaching PostShelf while phone access is off, or with the lock on;
- another container reaching the server through the Docker relay;
- the server contacting a host other than Instagram's media servers, or PostShelf Bridge running a request outside its
  read-only allow-list;
- path traversal in downloads, imports or media files;
- secrets or library data written to logs, or files created readable by other users.

**Out of scope**, for example:

- anything that needs software already running as the user's own account (it can read the files anyway);
- exposing PostShelf to a network or the internet on purpose (port forwarding, publishing the Docker port on
  `0.0.0.0`, tunnels, reverse proxies), which the documentation warns against;
- plain http while phone access is on, which is documented;
- Instagram's own behaviour, including account limits or challenges caused by using PostShelf Bridge;
- vulnerabilities in dependencies with no demonstrated impact on PostShelf (report those upstream).
