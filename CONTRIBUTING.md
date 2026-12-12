# Contributing to PostShelf

Thanks for wanting to help. PostShelf is a small project, and every bug report, idea and pull request is read.

By taking part, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

Links in this repository use `https://github.com/OWNER/postshelf`. Replace `OWNER` with the account that hosts your
copy.

## Ground rules

PostShelf has a few principles that shape what gets merged:

- **Local first.** The library stays on the user's computer. No accounts, no cloud services, no analytics, no
  telemetry.
- **The server never contacts instagram.com.** Only PostShelf Bridge does, read-only, at a slow pace and within fixed
  limits. A change that adds Instagram traffic, or any write action on Instagram (like, follow, save, comment), will
  not be accepted.
- **Not affiliated with Instagram or Meta.** Do not add Instagram's or Meta's logos, or anything that suggests an
  official connection.
- **No new runtime dependencies** without agreeing on it in an issue first.
- **Privacy in examples.** Never put real account names, captions, post links or exports in issues, tests, fixtures or
  screenshots. Use made-up data (accounts such as `example_demo`, links on `example.com`).

## Reporting bugs

Search the [existing issues](https://github.com/OWNER/postshelf/issues) first. Then open a new one with the **Bug
report** template, and include:

- what you did, what you expected, and what happened instead;
- how you run PostShelf (Docker or `npm start`), your operating system, and `node --version`;
- the error message, and the relevant lines from the server's log (`docker compose logs postshelf` with Docker).

Remove anything personal from logs and screenshots first. The demo library (`npm run demo`) is a good way to show a
problem without your own data.

**Security issues**: do not open a public issue. Follow [SECURITY.md](SECURITY.md).

## Suggesting features

Open an issue with the **Feature request** template. Describe the problem you want solved before the solution you have
in mind. Small, focused ideas are the most likely to land.

## Pull requests

1. For anything larger than a small fix, open an issue first, so we can agree on the approach.
2. Fork the repository and create a branch from `main`.
3. Set up and learn the scripts in [docs/development.md](docs/development.md). Work on a throwaway library
   (`.dev-data`, or the demo), never on your real one.
4. Make your change, with tests. Keep files under about 500 lines.
5. Run the full check, and make sure it passes:

   ```bash
   npm run check
   ```

6. Update the documentation in `docs/` (and the README, if it is a user-visible change) and add a line to
   [CHANGELOG.md](CHANGELOG.md) under **Unreleased**.
7. Open the pull request and fill in the template.

### What a good pull request looks like

- It does one thing. Unrelated clean-ups go in their own pull request.
- It follows the style of the code around it. See [Code style](docs/development.md#code-style).
- It has tests for new behaviour and for fixed bugs. Logic lives in `web/src/lib` and `web/src/state`, where it can be
  tested without a browser.
- UI text is plain and short, and works for right-to-left languages.
- Commit messages say what changed and why, in the imperative (`fix: keep the note when the save fails`).

## Licence of contributions

PostShelf is [MIT licensed](LICENSE). By submitting a contribution, you agree that it is licensed under the same
terms.
