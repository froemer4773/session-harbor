# Changelog

[Deutsch](CHANGELOG.md) · **English**

All notable changes to SessionHarbor, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

Versioning scheme: `MAJOR.MINOR.PATCH`. MAJOR and MINOR are raised by hand, PATCH is the number of commits on `main` (`git rev-list --count HEAD`) at the time of the change. The versions below were calculated retroactively from the Git history; so `1.1.31` is the state of commit number 31.

## [1.1.178] – 2026-12-30

### Added
- **Installation with Docker:** SessionHarbor is now also available as an image (`compose.yaml`), as a control centre without Claude Code and without local sessions. Installation via `setup.sh` is unchanged.

### Fixed
- Updated the `minimatch` dependency (possible CPU exhaustion, GHSA-p9q2-3w37-w9wr).

## [1.1.174] – 2026-12-28

### Added
- **Files in the shell:** The "Shell" tab of every host now has a "Files" button with the same file explorer as for Claude Code sessions. It starts in the home folder and reaches up to `/`, with the user's permissions (no `sudo`). Every access requires the shell confirmation (valid for 5 minutes).

### Fixed
- Files that report a size of 0 although they have content (e.g. under `/proc`) no longer download silently as empty files; you get an error instead.

## [1.1.167] – 2026-12-25

### Fixed
- If the connection drops, "No connection to the server." now appears when loading and removing passkeys, during first-time setup and when removing a host. When starting a Claude Code session in the terminal, the view shows the missing connection instead of the button doing nothing. Before, the passkey list stayed on "loading …" and the other buttons did nothing.

## [1.1.166] – 2026-12-25

### Fixed
- If the connection drops while creating, starting, stopping, renaming or deleting a Claude Code session, signing in or signing out, "No connection to the server." now appears. Before, the "Create" button stayed disabled, the sign-in page stayed silent and "Sign out" did nothing.

## [1.1.165] – 2026-12-25

### Fixed
- The host row shows a dimmed "?" instead of "0" when the state of the sessions is unknown (list not loaded yet or a remote host not responding).
- The host row queries each host at most once at a time; a hanging remote host no longer piles up SSH calls, and an older answer no longer overwrites a newer one.

### Changed
- Development: `npm test` forces `NODE_ENV=test` (the WebSocket tests failed with `NODE_ENV=production` in the shell) and stops with a clear message on Node below 22.12.
- Cleanup: an unused translation string, a double read of the device model, and the chip text keys are now type-checked.

## [1.1.162] – 2026-12-25

### Changed
- The host row on the dashboard now shows a Claude Code icon with the number of running sessions and a Docker icon with the number of running containers after the name. The second line shows the host's device, operating system, cores and memory instead of the session count (remote hosts also show the SSH address). If Claude Code is missing a dimmed "–" appears; Docker shows only when it is usable; unreachable hosts show "?". The values refresh every 30 seconds.
- The host check (local and over SSH) now also returns `hardware` (model, operating system, cores, RAM), read-only.

## [1.1.161] – 2026-12-25

### Added
- New built-in Docker template "Server OS (systemd, empty)": the same image as the Pi OS template, but with SSH only and no port 3100.

### Changed
- The former template "Pi OS (systemd)" is now called "SessionHarbor (Pi OS, systemd)" (same template ID, existing containers stay assigned). If you have already saved templates, the new one appears only after "Reset".

## [1.1.159] – 2026-12-25

### Added
- Docker management: the "Docker" tab of a host with usable Docker creates test containers from templates (built in: "Pi OS (systemd)" and "Client host (SSH only)"), lists them with status and ports, and stops, restarts and removes them, optionally with the image. Templates can be edited and reset in the settings. A one-time password appears only once and is not stored; a container with SSH can be added directly as a host.
- The app manages only containers with its marker and re-checks them before every action; foreign containers appear without buttons. Extra options pass through a table of all `docker run` options without a shell, dangerous ones are warned about before the start.
- Saving and resetting templates and starting and removing a container require a fresh confirmation.
- `npm run docker-check -w server` checks the Docker driver on the Pi with a throw-away container.

### Changed
- On narrow phones the key bar of the terminal shows Ctrl, Esc and Tab rotated upright so the labels no longer run into each other; arrows and Enter stay horizontal.

## [1.1.134] – 2026-12-24

### Documentation
- The section on the security reviews in README and SECURITY.md is shortened to a few sentences, without details on fixed findings or on the scope of the reviews.

## [1.1.132] – 2026-12-24

### Documentation
- README and SECURITY.md have a section on the security reviews carried out (security audit, external Strix test, Claude Code Security Review), with the results and what was not checked.

## [1.1.130] – 2026-12-24

### Security
Last items from the security audit:
- A login now expires after 7 days without use (before: a fixed 14 days from login); the 14-day limit stays. An open terminal keeps the session alive. Sessions started more than 7 days before the update sign out once.
- Scanning a host (fetching the fingerprint) and deleting a host now require a fresh confirmation, like adding and editing.

## [1.1.126] – 2026-12-24

### Security
More hardening after the security audit and an external assessment:
- The app now sets security headers: `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and a Content-Security-Policy. Responses under `/api/` are `no-store`. The `CSP_MODE` setting (`enforce`, `report-only`, `off`) switches only the CSP.
- Lockouts and counters per address merge IPv6 addresses into their /64 network and treat IPv4-mapped addresses like IPv4.
- The passkey login options are limited to 30 requests per address per minute.
- On start the app warns in the log if `TRUSTED_PROXIES` is not set and the app listens on the network.

## [1.1.120] – 2026-12-24

### Security
Hardening after a security audit (no exploitable vulnerability found, only availability and stability):
- Folder listings on remote hosts are limited: at most 100,000 entries, a field at most 8 KiB, the answer at most 32 MiB. Beyond that the app reports "This folder has too many entries to list" instead of blocking the service.
- Login checks at most 2 passwords at a time (6 wait, then 429 without counting as a failed attempt) and allows at most 30 attempts per address in 15 minutes. The lockout table is cleaned up and bounded.
- Passkey login: at most 20 open challenges per address and 2000 in total; a login without a matching challenge does not count toward the lockout.
- Terminals and shells reserve their slot before waiting for tmux or ssh and release it immediately on abort.
- The host check cache uses one consistent host number.

## [1.1.111] – 2026-12-24

### Added
- The host check detects Docker, on the Pi and on remote hosts. "Usable" means `docker info` works for the app's user (program present, service running, permission fine). The host header shows "Docker ✓" or "Docker ✗ not usable" (no chip without Docker); the details show version, path and, if something is wrong, the reason with a hint (group `docker`, start the service).
- Hosts with usable Docker get a "Docker" tab. For now it is an empty scaffold; container management follows later.

## [1.1.104] – 2026-12-24

### Changed
- The introduction on the settings page now mentions the palette and installing the app instead of "coming later".

## [1.1.100] – 2026-12-23

### Added
- All buttons in a glass look: soft surface with inner light, larger rounding, and on hover they lift, brighten and cast a shadow (the primary button glows lime green, delete and stop are tinted red). Every button now has an icon (Open, Start, Stop, Restart, Files, Disconnect, Upload, Save, Sign out and so on). On the phone, the header of the terminal and the shell, and "Files" in the session row, show only the icon.
- Sidebar: the categories "Hosts" and "Claude Code" have an icon and an arrow to expand and collapse them; their entries are indented with a small dot (green for sessions that are running). Collapsed, only one icon per area remains, without the names of hosts and sessions. A click on "Hosts" or "Claude Code" expands the sidebar and opens the category.
- The README, the architecture document, CONTRIBUTING, SECURITY and this changelog now also exist in English (`*.en.md`, `docs/ARCHITECTURE.en.md`), with new images (German and English), among them the file explorer. The palette is described in detail in the README (store favourite skills, proven prompts and command lines centrally and insert them in any session with one tap).

### Changed
- The app icons (favicon, 192 and 512 icon, home screen) have a transparent background instead of white. The maskable icon has a dark background, because Android otherwise puts white behind transparent icons. The addresses carry `?v=N` so that browsers and installed apps load the new icons.
- "+ Add host" and "+ New" are now "Add host" and "New" (the plus icon stands in front).

### Fixed
- The hints of the collapsed sidebar disappeared behind the content (terminal, cards). They now always sit on top.
- On the phone, "Dashboard" stayed active in the tab bar when you opened the Claude Code sessions of a host. Now "Claude Code" lights up.

## [1.1.92] – 2026-12-23

### Added
- The file explorer also works for Claude Code sessions on other hosts (list, download, upload, folders, rename, move, delete and ZIP download over SSH and `tar`). The other host needs Linux with GNU tools and `/proc`. (#17)

## [1.1.77] – 2026-12-23

### Changed
- In the terminal of a Claude Code session, "Files" is at the top instead of "Rename". Rename is in the session list behind "⋯". (#16)

## [1.1.75] – 2026-12-23

### Added
- File explorer per Claude Code session: the "Files" button in the session row opens a window for the project folder (never beyond it). Browse folders, download and upload files (several at once, also by dragging), create folders, rename, move, delete, and download selections and folders as ZIP. Nothing is overwritten silently. Limits: `MAX_UPLOAD_BYTES` (200 MB), ZIP 5000 files and 2 GiB, 6 transfers at the same time, 60 s idle. The reverse proxy needs `client_max_body_size 200m;`. (#15)

## [1.1.56] – 2026-12-23

### Changed
- Windows (palette, clipboard, files) now sit above the whole page, also above the sidebar. (#14)

## [1.1.54] – 2026-12-23

### Added
- The palette is maintained in the settings (add, edit, sort, remove). In the terminal of a session you only pick. (#13)

## [1.1.52] – 2026-12-22

### Added
- Palette with your own texts for the Claude Code session: one tap inserts the text (optionally with Enter), for example for install commands of skills. The texts are stored unencrypted in the database, so do not store keys or passwords. (#12)
- On the phone: a vertical swipe scrolls through the history (as soon as tmux requests the mouse), "Paste" and "Copy text" in the key bar.

## [1.1.47] – 2026-12-22

### Added
- SessionHarbor can be installed as a web app (PWA): manifest and icons (192, 512 and maskable), so that Chrome on the desktop and on the phone offers "Install app" and opens the app in its own window or from the home screen. The settings have an "Install as an app" card with a button as soon as the browser offers the installation. Installing works only over HTTPS. There is deliberately no service worker and no offline mode, so that old files are never served after a deploy. (#9)

## [1.1.43] – 2026-12-22

### Added
- `CHANGELOG.md` with retroactively calculated versions and GitHub releases. (#6)
- Version number `MAJOR.MINOR.PATCH` (PATCH = number of commits). It is shown at the bottom of the sidebar and in the settings in the "About SessionHarbor" card (with commit and build date). If the version on the server is newer than that of the loaded page after a deploy, the hint "Reload" appears. `GET /api/version` returns it behind the sign-in. (#7)

### Changed
- `setup.sh` clones with the full history (before: `--depth 1`), and `deploy.sh` fetches the history of an older shallow clone, because otherwise the number of commits is not known. (#7)

## [1.1.39] – 2026-12-22

### Changed
- The plus sign next to "Claude Code" in the left navigation is removed. You create new sessions in the "Claude Code sessions" tab of a host, on the phone with "+ New". (#5)

## [1.1.37] – 2026-12-22

### Added
- Sessions can be renamed in the app. This changes only the display name (navigation, list, terminal header, search); the tmux name and the remote name in Claude Code stay. The display name is also part of the backup. (#4)
- "Disconnect" in the terminal of a Claude Code session and in the host shell. The connection is closed and not rebuilt automatically. For a session tmux keeps running, for the host shell the shell is ended. (#4)

## [1.1.35] – 2026-12-22

### Fixed
- Error messages for a failed remote host contained German word fragments in the middle of English texts. (#3)

## [1.1.33] – 2026-12-22

### Changed
- The service and the configuration file are called `session-harbor` (`session-harbor.service`, `~/.config/session-harbor.env`). `scripts/install.sh` converts an older `tmux-manager` service and the old configuration file itself at the next deploy. The database file and the backup format keep the name `tmux-manager` for historical reasons. (#2)

## [1.1.31] – 2026-12-22

### Added
- The interface is bilingual: English (default) and German. The browser language is taken over, you switch on the sign-in page and in the profile, and the choice stays in the browser. (#1)

### Changed
- Server errors come as `{error, code, params?}` and are translated in the browser. New texts belong in both dictionaries under `web/src/locales/`; tests check that nothing is missing. (#1)

## [1.0.16] – 2026-12-22

### Changed
- README: comparison with Remote Control, Claude Desktop, Happy, CloudCLI and tmux/SSH, screenshots of the interface, development section as a short version (details in `CONTRIBUTING.md`).

### Fixed
- `setup.sh`: options are no longer lost when restarting from the clone, the one-liner asks properly again.

## [1.0.9] – 2026-12-22

### Added
- Running without HTTPS in a home network can be chosen (`INSECURE_HTTP=1`), `setup.sh` asks about it.

### Fixed
- The tab bar of the host page disappeared on "Details".

## [1.0.7] – 2026-12-21

### Added
- Sidebar with icons, collapsible to a narrow bar.
- `setup.sh` can install Claude Code after asking (`--install-claude`); installation test in a Docker container.

## [1.0.4] – 2026-12-21

### Added
- Simpler installation: `setup.sh`, `doctor.sh`, first-time setup in the browser with a setup code, README quick start.

## [1.0.3] – 2026-12-21

### Added
- Logo: README image, app icon in the navigation, favicon and home screen icon.

## [1.0.2] – 2026-12-21

### Changed
- Security: lock-out per user and queued, proxy trust configurable, fresh confirmation for changes to hosts.

## [1.0.1] – 2026-12-21

First public state. Scope:

- Create, start, stop, restart and delete Claude Code sessions (`claude --remote-control`, running in tmux); autostart when the app starts, resuming after a reboot, adopting existing projects.
- Terminal in the browser (xterm.js, WebSocket) on the desktop and on the phone, with a key bar.
- Sign-in with password and passkey; the sign-in mode can be switched on the host.
- Further Linux hosts over SSH: shell and Claude Code sessions; the app is not tied to one host.
- Host display (tmux, Claude Code, sign-in status), backup as a file (export/import).
