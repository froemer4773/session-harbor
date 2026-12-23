# Contributing

[Deutsch](CONTRIBUTING.md) · **English**

Bug reports, ideas and improvements are welcome.

- **Bugs and wishes:** as an issue, with the version, the system (distribution, Node and tmux version) and, if possible, the steps to reproduce and the log (`journalctl --user -u session-harbor`). **Please do not post credentials, keys, host names or addresses in issues.**
- **Security vulnerabilities:** not in public, see [SECURITY.en.md](SECURITY.en.md).
- **Code:** For larger changes please open an issue first. The rules for the code are in [CLAUDE.md](CLAUDE.md) (German), the structure is in [docs/ARCHITECTURE.en.md](docs/ARCHITECTURE.en.md). Before the pull request, `npm run check`, `npm test` and `npm run build` must run without errors (Node ≥ 22). Tests use stand-ins and never start a real tmux or ssh.
- **Language:** The interface is bilingual (English and German; new texts always go into both dictionaries under `web/src/locales/`). Comments and tests are in German. The documentation exists in German and English; whoever changes one version changes the other as well. Issues and pull requests may be in German or English.

## Developing

You can develop on Windows too, but the app runs on a Linux machine. tmux and node-pty do not exist on Windows, so tests use stand-ins. Vite 7 and Vitest 5 need Node 22.12 or newer. Real SSH connections exist only on the Pi; in tests a stand-in replaces `ssh`. On every push GitHub Actions checks types, tests and build (`.github/workflows/ci.yml`).

```bash
npm install
npm run check      # type check of both packages
npm test           # Vitest in the server
npm run build
npm audit          # should report 0 vulnerabilities
npm run dev -w server   # and in a second terminal:
npm run dev -w web      # Vite forwards /api to port 3100
```

Re-taking the images for the README (after changes to the interface): `npm run build`, then start the demo server with invented data (`cd server && npx tsx ../scripts/screenshots/demo-server.mts`) and run `node scripts/screenshots/take.mjs` in a second terminal (without arguments it creates the German images in `docs/images/` and the English ones in `docs/images/en/`; with `[URL] [de|en]` only one language). This needs `playwright-core` and a Chromium (notes at the top of `take.mjs`).

Testing the installation (needs Docker): `./scripts/test-install.sh` starts a fresh Debian 12 with systemd in a throw-away container, runs `setup.sh` there and checks the service, the first-time setup in the browser, `doctor` and a second run (download of about 500 MB, a few minutes, nothing is left on your machine). With `--github` it tests the whole way like a new user: the one-liner from the README, the program via `git clone` from GitHub (checks the pushed state of `main`); with `--keep` the container stays for inspection.

Only checkable on the Pi (real tmux and node-pty):

```bash
npm run tmux-check -w server       # tmux driver with a throw-away session
npm run pty-check -w server        # node-pty and tmux attach
npm run terminal-check -w server   # terminal start as in the app
npm run ssh-check -w server -- USER ADDRESS [PORT]   # real SSH route to another host (fingerprint, sign-in test)
```

Line endings are fixed to LF through `.gitattributes`, on Windows too (important for the scripts on the Pi).

### Deploying from Windows

For developers who work on Windows and deliver to a Pi (terminal on the development machine, not on the Pi). Only what has been pushed to GitHub is delivered: the Pi fetches it with `git pull`.

```powershell
$env:TMUX_PI_HOST = "pi@HOST"        # user and name or address of the Pi
.\scripts\deploy.ps1 -Dir session-harbor
```

The script connects over SSH and calls `scripts/deploy.sh` on the Pi. Without an SSH key it asks for the password every time. Set up a key once:

```powershell
ssh-keygen -t ed25519
type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh pi@HOST "mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys"
```

If the key has a passphrase ("Enter passphrase for key …"), ssh asks for it on every deploy as long as no `ssh-agent` runs on Windows (the service is disabled by default). Set it up once:

```powershell
# PowerShell as administrator
Set-Service ssh-agent -StartupType Manual
Start-Service ssh-agent
# normal PowerShell, enter the passphrase once (valid until restart or until the service stops)
ssh-add $env:USERPROFILE\.ssh\id_ed25519
```

You do not have to give the host with `-PiHost` every time: `[Environment]::SetEnvironmentVariable("TMUX_PI_HOST", "pi@HOST", "User")` sets it permanently. That only takes effect once the terminal program (for example Windows Terminal) has been closed completely and restarted; a new tab inherits the old state. In an open window, `$env:TMUX_PI_HOST = "pi@HOST"` helps.

After that `deploy.ps1` runs without prompts. "pi@HOST's password:" instead of the passphrase means that the public key is not yet in `~/.ssh/authorized_keys` on the Pi (see above).

### Typical pitfalls

- **Terminal stays empty although it says "connected":** Do not revert the build target `es2022` in `web/vite.config.ts` (bug in `@xterm/xterm` 6.0.0, details in [docs/ARCHITECTURE.en.md](docs/ARCHITECTURE.en.md)). To narrow it down, `npm run terminal-check -w server` on the Pi helps.

## License of contributions

The project is under the [PolyForm Shield License 1.0.0](LICENSE). With a pull request you declare that you hold the rights to your contribution and make it available under this license. You also grant the licensor the right to publish it under later or other licenses of the project (so the license can be changed later without asking every contributor individually). If you do not agree, please do not submit the contribution.

*Note for the operator: This paragraph is a draft and not legal advice. It should be reviewed before the project is opened widely for contributions.*
