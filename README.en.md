<p align="center"><img src="docs/images/logo.png" alt="SessionHarbor" width="360"></p>

# SessionHarbor

[Deutsch](README.md) · **English**

**Your Claude Code sessions in the browser: from your phone or from any computer, independent of your own work device.**

SessionHarbor is a small web app that runs on a Linux machine (for example a Raspberry Pi or a server). It starts and manages **Claude Code sessions** there (`claude --remote-control NAME`, running in tmux, so they keep going when the browser is closed) and offers a web terminal for them, on the desktop and on the phone. On top of that come a shell on the host, further Linux hosts over SSH and, where Docker runs, test containers from templates.

> **Not a product of Anthropic.** SessionHarbor is an independent project and has no connection with Anthropic. "Claude" and "Claude Code" are trademarks of Anthropic. You need your own valid Claude Code usage.

> **Security first.** Through the browser, the app gives access to a shell and to Claude Code on your machines. Run it only behind HTTPS, switch to "passkey only" after setup, and read [SECURITY.en.md](SECURITY.en.md).

## Quick start

On a Linux machine (tested: Raspberry Pi OS / Debian 12; Ubuntu and other Debian derivatives should work), as a normal user, not as root:

```bash
curl -fsSL https://raw.githubusercontent.com/froemer4773/session-harbor/main/scripts/setup.sh | bash
```

The script checks the machine, installs what is missing (after asking), builds the app, starts it as a service and at the end shows the **address** and a **setup code**. In the browser you enter the code, create your account and, in the profile, a passkey – done.

Do you want to look at the script first? Then do it like this:

```bash
curl -fsSL https://raw.githubusercontent.com/froemer4773/session-harbor/main/scripts/setup.sh -o setup.sh
more setup.sh            # space scrolls, q quits (less works too, if installed)
bash setup.sh            # with --dry-run it only shows what it would do; with --yes it asks nothing
```

Options: `--yes` (answer all questions with yes, except installing Claude Code), `--install-claude` (install Claude Code without asking), `--lan` (make the app reachable from other devices in the network, otherwise only on this machine), `--http` (together with `--lan`: running without HTTPS in a home network, see below), `--port N`, `--dry-run`.

**HTTPS or just HTTP in a home network:** By default the sign-in requires HTTPS, because browsers store the session cookie over plain `http://` only on your own computer (`localhost`). If you want to use the app from other devices, the script asks which way you want: **HTTPS** through a reverse proxy (default, see [Reverse proxy](#reverse-proxy-nginx-proxy-manager)) or **just HTTP in a home network** without a proxy. The second choice writes `INSECURE_HTTP=1` into the configuration. Then the password and the session travel unencrypted through your network and passkeys do not work (browsers allow them only over HTTPS). Choose this only in a trusted home network and never make the app reachable from the internet. With `--yes` it stays with HTTPS unless you give `--http`.

**Something does not work?** `npm run doctor` in the folder `~/session-harbor` checks everything and tells you for each problem what to do. If need be, see the [manual installation](#manual-installation) further down.

**Claude Code:** If it is missing, the script offers to run Anthropic's official install script (`curl -fsSL https://claude.ai/install.sh | bash`, you see the address first). You have to sign in yourself afterwards, on the machine, with `claude auth login`; that works only there. Without Claude Code SessionHarbor runs, but it does not start Claude Code sessions.

## Installation with Docker

The second way, for trying it out or if you run Docker anyway (`amd64` and `arm64`). Download [compose.yaml](compose.yaml), then in the same folder:

```bash
docker compose up -d
docker compose exec sessionharbor cat /data/setup-code   # setup code
```

Then open `http://localhost:3100`. The image is built with every release.

- **No Claude Code, no local sessions:** The container is only the control centre. Add your machines under "Hosts" via SSH, including the one Docker runs on. If `tmux` or Claude Code are missing there, the app says so and you install them through the shell.
- **From other devices** sign-in needs HTTPS (reverse proxy, then set `TRUSTED_PROXIES` to its address). For testing in your home network `INSECURE_HTTP=1` works, without passkeys and unencrypted. Both are commented out in `compose.yaml`.
- **Data** (database, SSH key) lives in the volume `sessionharbor-data`. `docker compose down -v` deletes it.
- **Update:** `docker compose pull && docker compose up -d`
- **Reset the password:** `docker compose exec sessionharbor node server/dist/tools/create-admin.js NAME`; sign-in mode: `… node server/dist/tools/login-mode.js status`
- **Build it yourself:** `docker build -t sessionharbor .` in the cloned repository.

## What it looks like

All images show a demo with invented data (hosts, sessions and addresses are made up). The glass-look interface is available in English and German; the German images are in [docs/images/](docs/images/).

### Dashboard and navigation

![Dashboard with host rows (counters for Claude Code and Docker, hardware details) and the sidebar expanded: Dashboard on the left, the categories Hosts and Claude Code, Settings and Profile at the bottom](docs/images/en/dashboard.png)

On the left is the **sidebar**, always visible on the desktop. Every area has its own icon:

- **Dashboard** is the start page with all hosts. Each host row shows counters for the running Claude Code sessions and (with Docker) the containers, below them the model, operating system, cores and memory of the host. This is also where you add a new host.
- **Hosts** (server icon): all machines SessionHarbor manages (the machine the app runs on, and further ones over SSH). The arrow expands and collapses the category, a click on an entry opens the host page.
- **Claude Code** (terminal icon): all sessions at a glance, with the status as a dot and as text (running or stopped). A click opens the terminal of the session.
- The **+** next to "Hosts" adds a new host.
- **Settings** and **Profile** (password, passkeys, sign-in name) stay fixed at the bottom.

### Collapsing the sidebar

![Collapsed sidebar: only icons, the name of the category appears above the content on hover](docs/images/en/seitenleiste-eingeklappt.png)

If you need space, collapse the bar with the round handle on its edge or with `Ctrl` + `B` into a narrow icon bar. What remains is **one icon per area** (Dashboard, Hosts, Claude Code, Settings, Profile), no names of hosts or sessions. On hover the name appears as a hint, always above the content. A click on **Hosts** or **Claude Code** expands the bar again and opens the category. On narrow windows (below 1100 px) it collapses by itself; your choice is remembered in the browser.

### Host page

![Host page with the tabs Claude Code sessions, Shell, Details and Backup, the session list and the form for a new session](docs/images/en/host-sessions.png)

Every host has four tabs: **Claude Code sessions** (list with status, Open, Start, Files and "⋯", next to it the form for a new session), **Shell** (a terminal on the host for updates and installations), **Details** (what is installed on the host) and **Backup** (export and import of the sessions). If tmux or Claude Code is missing on another host, the Sessions tab is locked, and the shell helps with installing them. All buttons carry an icon and react on hover with a slight lift and glow.

### The terminal of a session

![Terminal of a running Claude Code session in the browser with the buttons Palette, Files, Disconnect, Restart and Stop](docs/images/en/terminal.png)

A click on **Open** shows the running session in a terminal in the browser. At the top right are **Palette** (insert saved skills, prompts and commands with one tap, see [below](#the-palette-favourite-skills-and-proven-prompts-always-at-hand)), **Files**, **Disconnect** (closes only the connection, the session keeps running in tmux), **Restart** and **Stop**. You close the page, the session keeps running.

### The palette: favourite skills and proven prompts always at hand

<p>
  <img src="docs/images/en/palette.png" alt="Palette in the terminal of a session: saved texts to tap, such as install a skill, run tests, review before commit" width="49%">
  <img src="docs/images/en/einstellungen-palette.png" alt="Palette in the settings: label, text, Enter checkbox, sorting and removing" width="49%">
</p>

The palette is your **central text store for Claude Code**. You set up once what you need again and again, and bring it back in any session with **one tap**: in new projects just like in old ones, on every host, on the desktop and on the phone. No searching, no retyping, no pile of notes.

- **Install favourite skills and plugins:** Save the install command (for example `/plugin install …`) once and play it into a fresh session right away, instead of looking it up every time.
- **Proven prompts:** review before commit, "run the tests and fix failures", "carry on with the last task", your rules for commit messages or refactorings. What worked well is ready again in the next project.
- **Command lines:** `git status -sb`, build and test commands, or any line you otherwise type all the time.

**Central:** The palette belongs to your user, not to a session. A new Claude Code session needs no setup for it; the entries are there immediately, in all sessions on all hosts.

**How it works:**

1. **Create:** Settings → Palette → "Add entry": a label (shown on the button) and a text (may have several lines). With "Press Enter after inserting" the text is sent right away; without the checkmark it is only inserted, and you can adjust it before sending. Sort with the arrows, "Save" applies the list.
2. **Use:** In the terminal of a session tap "Palette" at the top, tap the entry, done: the text appears in the session.

**Limits:** at most 100 entries, label up to 60 and text up to 2000 characters, no control characters (except line break and tab), because they would act like key presses when inserted. The texts are stored **unencrypted** in the database: do not store keys or passwords. The palette is not part of the backup of the sessions; it lives in the database `data/tmux-manager.db`.

### Files of a session

![File explorer in the project folder of a session: folders, files, download, upload, new folder](docs/images/en/dateien.png)

The **Files** button opens a file explorer for the project folder of the session, also for sessions on other hosts: browse, upload and download (also by dragging onto the window), create folders, rename, move, delete, and download selections as ZIP. Nothing is overwritten silently.

### Details of a host

![Details tab with the check of tmux, Claude Code and sign-in, and the settings of the host](docs/images/en/host-details.png)

The check shows whether tmux and Claude Code are installed, whether a Claude sign-in is stored and under which user everything runs. Below it are the settings of the host (name, connection, project folder, Claude path).

### Docker containers for testing

![Docker tab of a host: template to deploy and the container list with state, ports and the buttons Stop, Restart, Add as host and Remove](docs/images/en/docker-container.png)

If a host has usable Docker, it gets a **Docker** tab: pick a template, deploy it, view containers, stop, restart, remove them or add one directly as a host. Details in the section [Docker containers for testing](#docker-containers-for-testing).

### On the phone

<p>
  <img src="docs/images/en/handy-dashboard.png" alt="Dashboard on the phone with the tab bar at the bottom" width="220">
  &nbsp;
  <img src="docs/images/en/handy-sessions.png" alt="Claude Code sessions of a host on the phone, the Claude Code tab is active" width="220">
  &nbsp;
  <img src="docs/images/en/handy-terminal.png" alt="Terminal on the phone with a key bar for Ctrl, Esc, Tab, arrows and Enter" width="220">
</p>

On the phone, a **tab bar** at the bottom replaces the sidebar (Dashboard, Claude Code, Settings, Profile). The "Claude Code" tab also lights up on the session tabs of a host. In the terminal the whole screen belongs to the session, the header shows only icons, and a **key bar** provides what the phone keyboard lacks: `Ctrl`, `Esc`, `Tab`, arrows and Enter, plus **Paste** and **Copy text**. Over HTTPS the app can be installed as an app (icon on the home screen, own window).

## What it is good for

- You work a lot with Claude Code and want to continue working on running sessions from anywhere, without your laptop having to be on.
- Sessions start again by themselves after a restart of the machine (autostart, `--continue`).
- Several machines in one place: the machine the app runs on, and further Linux hosts over SSH.
- A shell on the host for updates and installations, without additional remote maintenance software.
- Your favourite skills, proven prompts and command lines live centrally in the **palette** and are at hand in every new project with one tap.

## And what about Remote Control, Claude Desktop and other tools?

Claude Code brings a lot with it itself, and there are good tools around it. SessionHarbor **replaces none of them, it complements them**: the app starts your sessions with `claude --remote-control`.

What SessionHarbor adds, in one sentence: **Claude Code sessions on your own machines that are back by themselves after a restart, with a terminal and a shell in the browser, protected by a passkey, installed with one script.**

**With and without Remote Control.** SessionHarbor is itself a remote control for Claude Code: a web page that you open in your home network or (behind HTTPS) over the internet, on a phone, tablet or any computer with a browser. There you see all sessions and keep working right in the terminal.

This is an advantage above all if you **do not have Remote Control**. Remote Control and the Claude app for on the go require signing in to Claude Code with a claude.ai subscription. With an API key, through Amazon Bedrock or behind a proxy they do not exist. SessionHarbor needs none of that: the sessions run on your machine in tmux, and you operate them through its own page, without Claude Desktop and without claude.ai/code. If you do have Remote Control, it stays usable as well, because the app starts every session with `claude --remote-control`.

| Tool | What it does well | Where SessionHarbor does something different |
| --- | --- | --- |
| **Remote Control** (Anthropic, `claude remote-control`) | Operate a running session from the phone or browser (Claude app, claude.ai/code), push notices, server mode with several sessions | Works only with a claude.ai subscription. SessionHarbor also works with an API key, Bedrock or a proxy, because you operate the session through your own page. Remote Control runs as a normal process on the machine. If the terminal is closed or the machine restarts, the session is offline until you bring it back yourself; Anthropic recommends tmux or screen on remote machines. SessionHarbor takes care of exactly that: tmux, autostart when the app starts, resuming with `--continue`. Plus a terminal and a shell in the browser |
| **Claude Desktop, Code tab** (Anthropic, also over SSH to other machines) | Comfortable interface, several sessions in parallel, local, in the cloud or over SSH | You need the program on the machine you sit at. On the remote machine it installs Claude Code and a helper program. SessionHarbor runs in the browser, on any device, without a program on the client |
| **Claude Code on the web** (Anthropic, cloud sessions) | Tasks without your own hardware, repo on GitHub | Runs in Anthropic's cloud. SessionHarbor is meant for sessions that should run on your machines: your own files, your own tools, your own MCP servers |
| **Happy** (open source, phone app and desktop) | Operate Claude Code from the phone, end-to-end encryption, voice, push notices | Its own app for iOS and Android at the center. SessionHarbor is a self-hosted web page without any further app, with management of several machines and a host shell |
| **CloudCLI / Claude Code UI** (open source, self-hostable) | Chat interface, files and Git in the browser, several agents (Claude Code, Cursor CLI, Codex) | A development environment in the browser. SessionHarbor is deliberately smaller: it manages the sessions and their terminals on several machines and takes care that they run |
| **tmux + SSH by hand** (for example with Termius on the phone) | Maximum freedom, nothing to install | This is the foundation SessionHarbor builds on. The app takes over creating, resuming, starting after a restart and the overview of several machines, and on the phone you need no SSH key |

There are further small projects that combine tmux with a web interface for Claude Code (for example ClawIDE). So the idea is not new, and that is good: it shows the need is real. SessionHarbor puts the emphasis on **operation and security** (autostart, passkey, host keys confirmed by fingerprint, an install script with checks, `npm run doctor` tells you what to do when there are problems).

### Common objections

**"Claude can do that already."** In part, and that is exactly what SessionHarbor builds on. Remote Control operates a running session remotely. It does not make sure the session is back after a restart, and it does not give you a shell on the machine. SessionHarbor does both, and Remote Control stays usable alongside.

**"Then I will take Claude Desktop with SSH."** That is a good choice if you work at a desktop anyway. SessionHarbor is meant for the case that you only have a browser (phone, tablet, someone else's computer) or do not want to install a desktop app.

**"I already use Happy or CloudCLI."** Then you do not have to switch. SessionHarbor fits if you want a small, self-hosted page that only manages sessions and hosts, and if you value passkey sign-in and a setup that works without Docker too.

**"tmux and SSH are enough for me."** Then you probably do not need SessionHarbor. It pays off as soon as you have several sessions or machines, work from the phone, or want everything to run again after a restart without you signing in.

**"I have no subscription, only an API key."** Then there is no Remote Control for you, and the Claude app for on the go stays closed to you. With SessionHarbor you still work on your running sessions from anywhere: in the browser terminal, on your own machine, without another account.

**"A shell in the browser is a risk."** Yes, which is why security comes first: passkey requirement possible, fresh confirmation before the host shell, its own SSH key and confirmed fingerprints, HTTPS as the default. What the app can do and what it does not protect against is stated openly in [SECURITY.en.md](SECURITY.en.md).

**"Source-available instead of open source?"** The license ([PolyForm Shield](LICENSE)) allows any use, also in a company, and changing the software. Forbidden is only using it to offer a competing product or service. The source code is open, the license is not an OSI license (see below).

### When you do not need SessionHarbor

- You only want to steer a session on your work computer from the phone now and then: Remote Control is enough.
- You always work at a desktop and have Claude Desktop: the Code tab with SSH covers that.
- You want a development environment with a file tree, Git and an editor in the browser: CloudCLI is closer to that.
- You have no machine of your own (Pi, home server, VPS): cloud sessions from Anthropic are simpler.

*State of the statements about other tools: December 2026, according to their own documentation ([Remote Control](https://code.claude.com/docs/en/remote-control), [SSH in Claude Desktop](https://code.claude.com/docs/en/desktop-ssh), [Happy](https://happy.engineering/docs/), [CloudCLI](https://github.com/siteboon/claudecodeui)). The tools develop quickly. If something is no longer correct, please say so in an issue.*

## Security reviews

The app was reviewed for security several times: with a security audit skill (three runs), with an external test from outside (Strix) and with a Claude Code Security Review. No vulnerability that could be exploited was found. Smaller notes were fixed. These are automated reviews, not a test by specialists, and they do not find everything. If you find a vulnerability, please report it privately (see [SECURITY.en.md](SECURITY.en.md)).

## License

[PolyForm Shield 1.0.0](LICENSE). You may use, change and pass on the software for any purpose (private, in a company, internal), **except** to offer a product or service that competes with SessionHarbor. This is **not** an open-source license in the sense of the OSI but a "source-available" license; the source code is open, selling it as your own product is not. The license text in [LICENSE](LICENSE) is what counts. This is not legal advice. Third-party licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Contributions: [CONTRIBUTING.en.md](CONTRIBUTING.en.md).

**Locked out (new phone, passkeys gone, password forgotten)?** See the section [Sign-in: switching password and passkey on and off, emergencies](#sign-in-switching-password-and-passkey-on-and-off-emergencies). Short version: on the server `npm run login-mode -w server -- password`.

Structure and decisions are described in [docs/ARCHITECTURE.en.md](docs/ARCHITECTURE.en.md).

## Status

Tried on Raspberry Pi OS (Debian 12, aarch64) with Node 22, tmux 3.x and Claude Code. Other Linux systems with systemd should work but are not tested. The installation guide below has not been played through on many fresh systems; feedback is welcome.

Done: sign-in (password and passkey, switchable to passkey only, sign-in name changeable), create, start, stop, restart and delete Claude Code sessions, autostart, web terminal with a key bar for the phone, file explorer per session (also on other hosts, with ZIP download), a palette of saved texts and the clipboard in the terminal, installable as an app (PWA), interface in English and German, host shell, further hosts over SSH (with Claude Code sessions and shell), settings per host, backup per host (export/import), responsive interface.

## Usage

**Terms:** What the app starts is called a **Claude Code session**. "Shell" is the normal terminal on a host. tmux appears only in the host details and as the hint "tmux missing".

**Language:** README and documentation exist in German and English (`README.md`, `README.en.md` and so on). The interface exists in English (default) and German. As long as nothing has been chosen by hand ("Automatic"), the app follows the browser language on every visit and stores nothing. You can switch on the sign-in page and in the profile; only a choice made by hand is stored in the browser (`localStorage`).

**Desktop (from 900 px width):** the fixed sidebar on the left, the content on the right. The sidebar always has the same areas:

- **Dashboard** (also a click on the icon and title): the host list with "Add host".
- **Hosts:** all hosts to jump to (the Raspberry Pi the app runs on, and further ones).
- **Claude Code:** all sessions with status, grouped by host, with a direct jump to the terminal.
- **Settings:** the **palette** (your favourite skills, prompts and commands that you insert in the terminal with one tap, see above), "Install as an app" and "About SessionHarbor" (version, commit, build date).
- At the very bottom the **profile** with the sign-in name (password, passkeys, sign-in name, sign out).

**Host page:** At the top the name and status of the host, below it the tabs. There are **Shell**, **Details** and **Backup**. **Claude Code sessions** comes first and appears only where it is usable: on the Raspberry Pi always, on other hosts once tmux and Claude Code are installed there.

- **Claude Code sessions:** list with search and status (running, stopped). Per session "Open" (running) or "Start" (stopped) takes you on, behind "⋯" are Rename, Restart, Stop and Delete. "Rename" changes only the display name in the app (navigation, list, terminal header); the tmux name and the remote name in Claude Code stay, and if you leave it empty the tmux name applies again. On the desktop the form "New Claude Code session" stands next to it, on the phone behind "New". In the terminal of a session the top shows "Palette", "Files", "Disconnect", "Restart" and "Stop". "Disconnect" (also on the phone) closes only the connection, the session keeps running in tmux, and "Reconnect" brings it back. In the shell of a host "Disconnect" ends the shell, because no tmux sits in between there; the connection is not rebuilt by itself afterwards.
- **Shell:** a normal terminal on the host, see below.
- **Details:** built the same for every host: "Details" (the check: tmux, Claude Code, Claude sign-in, user, project folder, recheck), "Settings" (name, connection, project folder, Claude path, "Edit") and for other hosts "Remove host".
- **Backup:** export and import of the sessions of this host.

**Files of a session:** In the row of every Claude Code session the "Files" button opens a file explorer for the project folder (never beyond it). You can browse folders, download and upload files (several at once, also by dragging onto the window; folders cannot be uploaded), create new folders, rename, move and delete. Multiple selection is possible. The app downloads folders and selections as ZIP (uncompressed, at most 5000 files and 2 GiB). An existing file is never overwritten silently: the app asks (overwrite, upload under a new name, skip). An uploaded file may be at most `MAX_UPLOAD_BYTES` large (default 200 MB), at most 6 transfers run at the same time, and a transfer without progress is aborted after 60 seconds. This also applies to sessions on other hosts (as long as the host is reachable). Other hosts need Linux with GNU tools (`realpath`, `find`, `stat`, `tar`, `head`, `ln`, `mv`) and `/proc`; a ZIP download there fails with an error if a file changes while it is being packed (then just download again).

**Phone (below 900 px):** separate screens with a tab bar at the bottom: **Dashboard**, **Claude Code** (last opened session), **Settings** and **Profile**. In an opened terminal the whole screen belongs to the terminal: at the top a back arrow, session selection and status, at the bottom the key bar with Ctrl (applies to the next character), Esc, Tab, arrows, Enter, Paste and Copy text (shows the screen text for selecting). In the header the buttons show only icons, the name stays as a label for screen readers. A vertical swipe scrolls through the history as soon as tmux requests the mouse (`mouse on`).

Every screen has its own address after the `#` (`#/hosts`, `#/hosts/ID/sessions|shell|details|sicherung`, `#/terminal/ID`, `#/profil`, `#/einstellungen`; the Raspberry Pi has the ID `pi`). So the back button of Android and reloading stay on the same screen.

## Manual installation

The setup script (see Quick start) does everything described here. If you prefer to do it yourself or use another distribution, the individual steps are here.

### Requirements

- Linux with systemd. User services must also run without being signed in: `sudo loginctl enable-linger $USER` (once).
- Node.js version 22.12 or newer (the wanted version is in `.nvmrc`, easiest with nvm), `git` and `tmux`.
- `build-essential` and `python3`, because `node-pty` is built during `npm ci`.
- Claude Code installed and signed in (`claude auth login`), default path `~/.local/bin/claude`.

### First installation

```bash
git clone https://github.com/froemer4773/session-harbor ~/session-harbor
cd ~/session-harbor
nvm install                          # Node version from .nvmrc (22), then: nvm use
./scripts/install.sh                 # creates the systemd user service and enables it
```

Create the configuration before the first start (see below). If a reverse proxy runs on another device, the file needs at least `HOST=` with the LAN address of the Pi:

```bash
echo "HOST=192.168.1.50" >> ~/.config/session-harbor.env   # enter the Pi's own address
./scripts/deploy.sh                                   # pull, npm ci, build, start the service, health check
```

Then fetch the setup code (`cat data/setup-code`), open the app in the browser and create the account. Alternatively in the terminal: `npm run create-admin -w server -- NAME` (the password is asked for with hidden input, at least 12 characters).

`create-admin` needs an interactive terminal. With the same command you reset the password later; this ends all sign-in sessions. For password and passkey see the section "Sign-in" below (once the passkeys are set up, password sign-in can be switched off).

After that the app is reachable at `http://HOST:PORT`. Access from outside and HTTPS are handled by a reverse proxy (see below). The service is operated with `systemctl --user status|restart|stop session-harbor`.

## Updating

To update, call `./scripts/deploy.sh` in the app folder. The script fetches the latest state, uses the same Node version as the service (`.nvmrc`, at least 22), updates the service file, installs with `npm ci`, rebuilds, restarts the service and checks `/api/health`. At the end it says "OK: App läuft." (the script output is German). Running tmux sessions survive the restart.

**Installing as an app:** Over HTTPS, Chrome offers "Install app" (desktop: icon in the address bar or the menu, Android: menu or the hint at the bottom), and the settings have the card "Install as an app" with a button. After that SessionHarbor opens in its own window or from the home screen, without the browser bar. On the iPhone it works through Share → "Add to Home Screen". Without HTTPS (`INSECURE_HTTP=1` in a home network) Chrome does not offer the installation. The app still needs the connection to the server, it does not run offline. If the icon on the phone or desktop still shows an old picture after an update, remove the installed app and install it again.

Which version is running you see at the bottom of the sidebar and in the settings ("About SessionHarbor"); after an update on the server, open tabs show the hint "Reload". What changed in which version is in [CHANGELOG.en.md](CHANGELOG.en.md).

After an update, reload the page in the browser with `Ctrl+F5`, and on the phone close the tab and open it again; otherwise the old version may still be in the cache.

## Configuration

Two technical names are still called `tmux-manager` for historical reasons: the database file `data/tmux-manager.db` and the backup format `tmux-manager-config` (file name of the backup). Renaming them would make existing data and backup files unusable. The service and the configuration file are called `session-harbor`; `scripts/install.sh` converts an older `tmux-manager` service and the file `~/.config/tmux-manager.env` itself at the next deploy.

Optional file `~/.config/session-harbor.env` (one variable per line, after changes `systemctl --user restart session-harbor`):

| Variable | Meaning | Default |
| --- | --- | --- |
| `HOST` | Address the app listens on. If the proxy runs on another device, enter the LAN address of the Pi | `127.0.0.1` |
| `PORT` | Port of the app | `3100` |
| `ALLOWED_ORIGIN` | Fixed origin for requests, e.g. `https://tmux.example.com`. Without it the origin is checked against the Host header | not set |
| `INSECURE_HTTP` | `1` = session cookie without `Secure`, so that sign-in also works over `http://` from other devices. Only for running in a home network without HTTPS (password and session unencrypted, no passkeys); never make it reachable from the internet. Only the value `1` counts | not set (HTTPS required) |
| `TRUSTED_PROXIES` | Addresses or networks (comma-separated) whose `X-Forwarded-For` the app believes for the client address (lock-out, log). `none` = never | local network (`loopback, linklocal, uniquelocal`) |
| `DATA_DIR` | Folder of the SQLite database | `data/` in the repo folder |
| `PROJECTS_DIR` | Base folder of the projects of this Pi (default; changeable in the app under Details → Settings, which then takes precedence over the file) | `~/tmux_projects` |
| `CLAUDE_BIN` | Path to Claude Code on this Pi (default, also changeable in the app) | `~/.local/bin/claude` |
| `MAX_UPLOAD_BYTES` | Largest allowed uploaded file in the file explorer, in bytes (invalid values count as not set). The proxy must let at least this much through, see below | `209715200` (200 MB) |
| `CLAUDE_CONFIG_DIR` | Folder with the `.claude.json` of Claude Code | `~` |

## Reverse proxy (Nginx Proxy Manager)

Proxy host with these values, each in the separate fields (do not write scheme, host and port as a URL into one field, otherwise the proxy answers with a 500):

- Scheme `http`, Forward Hostname/IP = address of the Pi (without `http://`), Forward Port `3100`.
- Switch on **Websockets Support**, the terminal needs it.
- SSL certificate for the domain, "Force SSL".

- **Uploads in the file explorer:** A proxy with a small default limit rejects larger uploads (plain nginx for example from 1 MB; with Nginx Proxy Manager the default may be higher, please check). For uploads up to 200 MB, enter `client_max_body_size 200m;` in the "Advanced" field (Custom Nginx Configuration) of the proxy entry (adjust accordingly if you change `MAX_UPLOAD_BYTES`). For long transfers raise the time limits, e.g. `proxy_read_timeout 300s;` and `proxy_send_timeout 300s;`. For downloads no buffering setting is needed: the app switches it off itself (`X-Accel-Buffering: no`). The proxy must speak HTTP/1.1 to the app (nginx: `proxy_http_version 1.1;`, needed for WebSockets anyway): with HTTP/1.0 an aborted ZIP would look like a clean end (it would still have no directory at the end).

The Pi should get a fixed address in the router, otherwise the proxy entry points nowhere after a change. In the home network the app's port is open and protected only by the sign-in; from the internet only the proxy is reachable.

Passkeys are bound to the domain under which they were created. After a domain change they have to be created again (with "passkey only", first allow the password again with `login-mode password`, see "Sign-in"). Passkeys do not work over the IP address.

## Sign-in: switching password and passkey on and off, emergencies

**The most important thing first:** Everything about the sign-in is set **on the Pi over SSH**, never in the app. That is intentional: whoever reaches the app cannot open a back door for themselves this way. The command is called `login-mode`, the password is reset by `create-admin`.

### The two sign-in modes

| Mode | Sign-in | Password endpoints of the app |
|---|---|---|
| `password` (default after setup) | password **and** passkey | on |
| `passkey` | passkey only | off (answer 404: sign-in, "change password", password confirmation) |

In `passkey` mode there is nothing left on the outside that could be guessed with passwords. The password stays stored in the database, so you can switch back at any time.

### Commands (on the Pi, in the app folder)

```bash
cd ~/session-harbor                                 # app folder; Node >= 22: source ~/.nvm/nvm.sh && nvm use 22
npm run login-mode -w server -- status            # shows the current mode and the number of passkeys
npm run login-mode -w server -- passkey           # passkey only (all sessions end, sign in again)
npm run login-mode -w server -- password          # allow password and passkey again (fallback)
npm run create-admin -w server -- NAME            # set a new password (at least 12 characters), ends all sessions
```

- The argument comes **directly** after `--`, exactly one: `status`, `passkey` or `password`. It takes effect **immediately**, a restart of the service is not needed.
- `passkey` is refused as long as **no** passkey is registered (otherwise you would lock yourself out). It ends all sessions, also those signed in with a password.
- `password` changes no password and deletes no passkeys, it only allows password sign-in again.
- You can change the **sign-in name** in the app under Profile. `create-admin NAME` and the name when signing in must then be the **current** name: `login-mode status` shows it. `create-admin` refuses a different name as soon as a user exists.
- `create-admin NAME` sets the **password** anew (or creates the user) and needs an interactive terminal. It changes nothing about the sign-in mode. In `passkey` mode a new password only helps after you have allowed password sign-in again with `login-mode password`.

### Emergencies: what to do if …

| Situation | Solution |
|---|---|
| **New phone or computer, an old passkey still works** | Sign in with the old device → Profile → "Add passkey" (the app asks by passkey first) → sign in on the new device. Remove the old passkey in the profile afterwards. At least one passkey always remains. |
| **All passkeys unusable** (device lost, replaced, domain changed) | 1. On the Pi: `npm run login-mode -w server -- password`. 2. Sign in to the app with user name and password. 3. In the profile remove the old passkeys and create a new one on the new device. 4. On the Pi: `npm run login-mode -w server -- passkey`. |
| **Passkeys unusable and password forgotten** | On the Pi: `npm run login-mode -w server -- password`, then `npm run create-admin -w server -- NAME` (new password), then as in the row before from step 2. |
| **Only the password forgotten** (passkey works) | Nothing needed, sign in with the passkey. A new password is set by `create-admin`. |
| **Not sure how things stand right now** | `npm run login-mode -w server -- status` |
| **No SSH access to the Pi** | There is no way from the app, that is the security. First get onto the Pi again (keyboard and screen, another SSH key), then the lines above. |

Important with a **domain change** (e.g. a new proxy entry): passkeys are bound to the domain, the old ones no longer apply. Before the change switch back to `password`, afterwards create new passkeys and set `passkey` again.

Recommendation: always have **at least two passkeys** on two devices (e.g. phone and computer), then you almost never need the emergency routes.

### Sign-in in everyday use

- **Creating a passkey:** signed in, Profile → "Passkeys" → "Add passkey" (fingerprint, face or device PIN). At most 20, removable individually. In `passkey` mode the app asks for a fresh passkey confirmation for this, and the last passkey cannot be removed.
- **Host shell:** Before opening, the person is confirmed again (password in `password` mode, passkey in `passkey` mode). The confirmation is valid for 5 minutes.
- **Lock-out:** After 5 failed attempts from the same address there is a 15-minute pause. A sign-in is valid for 14 days.
- **Technical:** The sign-in mode is in the database (`data/tmux-manager.db`, table `settings`, key `login_mode`) and is read on every request. The sources are `server/src/loginMode.ts` and `server/src/tools/login-mode.ts`, details in [docs/ARCHITECTURE.en.md](docs/ARCHITECTURE.en.md).

## Claude Code sessions

- Name and folder: letters, digits, `_` and `-`, up to 40 characters, not starting with `-`. The folder lies in the project folder of the host (on the Raspberry Pi by default `~/tmux_projects`) and is created if needed.
- What is started is `claude --remote-control NAME` in the project folder. `--continue` is added from the second start on if "Resume after reboot" is chosen.
- **Adopt existing project** (checkbox in the form): the folder must already exist, otherwise nothing happens (409). The app never creates it anew and does not change its content. Already the first start uses `--continue`, so Claude continues the last conversation in this folder. If you move a project with a Claude history, you must move the folder, the history folder (`~/.claude/projects/…`) and the key in `~/.claude.json` together.
- If the app creates a folder itself on the Raspberry Pi, it enters it in `~/.claude.json` as trusted, otherwise Claude Code asks at the first start. Existing folders are never marked as trusted automatically, and on other hosts the app enters nothing at all.
- When the app starts, all sessions with autostart that are not running are created: first on the Raspberry Pi, then on every other host. A host that is not reachable is reported in the log and skipped.
- The name is unique per host. If it is called like an already running tmux session that does not come from the app, it is rejected (409). Foreign tmux sessions are never managed, stopped or deleted.
- "Delete" ends the session and removes the entry. The project folder stays.
- Closing the terminal in the browser ends only the connection, the session keeps running. At most 8 terminals at the same time.

## Hosts

The app knows the **Raspberry Pi** (where it runs) and any number of further **Linux hosts over SSH**. The app itself is detached from the sessions: every host has the same tabs and the same settings.

**Adding a host** (Dashboard → "Add host"):

1. Enter name, address (IP or DNS name), port and SSH user, "Get fingerprint".
2. Compare the displayed fingerprint on the host: `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. Confirm only if it matches. The app remembers this host key and aborts if it changes.
3. Enter the **public key of the app** (it is displayed, with "Copy key") on the host in `~/.ssh/authorized_keys` of the SSH user (folder `.ssh` with permissions 700, file with 600).
4. In the details click "Recheck": reachability, tmux, Claude Code, user. The app's key is in `data/ssh/id_ed25519` (without passphrase, only for the app, not in the repository and not in the backup).

**What another host can do:**

- **Shell:** always, as soon as it is reachable, also without tmux. tmux can be installed there.
- **Claude Code sessions:** only if tmux **and** Claude Code are installed on the host (Claude by default under `~/.local/bin/claude`). Otherwise the tab says "tmux missing" or "Claude Code missing".
- If a host is down, it does not slow down the list: its sessions show "unknown", actions on them report an error, the entry stays.
- **Remove host** deletes only the entry and the session entries in the app. tmux sessions running on the host stay, and you should delete the app key in `authorized_keys` there yourself.

**Settings of a host** (Details → "Settings" → "Edit"):

- You can change name, project folder and Claude path, for other hosts also address, port and SSH user. Paths are absolute or start with `~/`.
- If address or port change, the app fetches the fingerprint anew, and it must be compared and confirmed as when adding.
- The **project folder** can be changed only as long as the host has no Claude Code sessions in the app: their folders are resolved relative to it, a new folder would be created empty at the next start. The **SSH user** can be changed with sessions only if the project folder is absolute (`~/` would otherwise point to another home).
- On the **Raspberry Pi** the entries from the app take precedence over `PROJECTS_DIR` and `CLAUDE_BIN` of the configuration file. If you enter the previous value again, the file applies again. A change takes effect immediately, without a restart.

**Shell:** The "Shell" tab of a host opens the login shell, on the Raspberry Pi that of the app user, on other hosts `ssh -tt` with the key of the app. This is powerful (updates, installations), so the app asks for a fresh confirmation first (password or passkey, valid for 5 minutes). At most 4 shells at the same time. The log contains only opening and closing with user, address and duration, never input. Whoever takes over the app would get onto all hosts that way: the app's key, the confirmation and the log mitigate this but do not replace secure operation (see [SECURITY.en.md](SECURITY.en.md)).

**Files in the shell:** The "Files" button in the shell header opens the same file explorer for the whole host: it starts in the home folder and reaches up to `/`, with the user's permissions (no `sudo`). Every access requires the shell confirmation; after 5 minutes the app asks again.

## Host check

Every host has the card "Details" under Details with a check: whether tmux and Claude Code were found (version, path), whether a sign-in is stored at Claude (with expiry date), the Linux user under which Claude and the sessions run, and the project folder. At the top of the host page short chips show this (e.g. "tmux ✗ missing"). "Recheck" asks anew. For other hosts the check runs over SSH, and the details say what is wrong: "unreachable", "key missing on the host" or "fingerprint changed".

The check uses `claude auth status --json` and takes over only whether you are signed in and until when. Account data such as the email address is not shown. Whether the subscription is currently active only shows when Claude is used. If the sign-in has expired or is missing, sign in again on the host with `claude auth login`.

## Profile

At the bottom of the sidebar (phone: "Profile" tab): the **sign-in name** (changeable, the app asks for a fresh confirmation for it; passkeys and password stay valid), **change password** (only in `password` mode), **passkeys** and **sign out**.

## Docker containers for testing

If a host has usable Docker (the app user is in the group `docker`, the host details show "Docker ✓"), its page gets a **Docker** tab. There you start test containers from templates, see them with status and ports, and can stop, restart and remove them (optionally with the image). Three templates are built in. Before the start the app shows the complete command and warns about options that give the container access to the host:

![Deploy dialog: the complete docker run command, a warning about privileged options and published host ports](docs/images/en/docker-deploy.png)


- **SessionHarbor (Pi OS, systemd):** a rebuild of a freshly installed Raspberry Pi OS Lite with SSH, user `pi` and sudo. For trying out the installation of SessionHarbor without touching a real Pi. The container is privileged (systemd needs that) and listens on all interfaces of the host. Besides SSH (22) it also publishes port 3100 so you can open the freshly installed app in the browser.
- **Client host (SSH only):** a minimal Debian host with SSH into which the app's key is already entered. With "Add as host" you can then set it up directly as another host.
- **Server OS (systemd, empty):** the same image as the template above, but with SSH (22) only and no port 3100, as a base for anything else. User `pi` with sudo, app key and one-time password like the others.

![Settings, Docker section: the three built-in templates with Edit, Add template and Reset to default](docs/images/en/einstellungen-docker.png)

You change templates (Dockerfile or image, ports, environment, extra options) under Settings → Docker; "Reset" restores the three built-in ones. Dangerous extra options (for example `--privileged` or `-v`) are shown with a warning and the complete command before the start.

![Access data after deploying: user pi and a one-time password with the button Copy password](docs/images/en/docker-zugang.png)

- Where a template sets a password, it appears **once** after the start and is not stored anywhere. Copy it right away.
- Saving or resetting templates, starting a container and removing one ask for a fresh confirmation (password or passkey). Stop and restart do not.
- The app manages only containers it created itself (they carry a marker). Other containers on the host are listed, but without buttons.
- Docker assigns the host ports; they can change after the container is restarted. A container entered as a host must then be adjusted.
- Docker access is root access on the host. See [SECURITY.md](SECURITY.en.md).

## Backup

On the host page in the "Backup" tab, each for this host:

- **Download:** JSON file with the Claude Code sessions of the host (name, folder, autostart, resume). Password, passkeys, sign-in sessions, host settings and project folders are not included.
- **Import:** Creates the sessions from the file on this host. Existing names and names of running tmux sessions are skipped, nothing is overwritten and nothing is started. With autostart the sessions start at the next start of the app (`systemctl --user restart session-harbor`). Folders that are created then are not yet marked as trusted, Claude Code asks once; confirm that in the web terminal.

Rebuilding on a fresh Pi: install, create the admin, import the backup, create the passkeys again (afterwards `login-mode passkey` if needed, see "Sign-in"), add the other hosts again. The database `data/tmux-manager.db` also contains the credentials and the host keys; it does not belong in the repository or in a shared storage.

## Development

Contributing, development environment, tests and notes on testing the installation are in [CONTRIBUTING.en.md](CONTRIBUTING.en.md). The short version (Node 22.12 or newer):

```bash
npm install
npm run check   # type check
npm test        # tests
npm run build
```

## Troubleshooting

- **First:** `npm run doctor` in the app folder checks requirements, service and configuration and names the remedy for every problem.
- **Log:** `journalctl --user -u session-harbor -n 50 --no-pager`. The terminal logs opening, first output, end of the tmux client and, on closing, the counters `bytesOut` and `messagesIn`.
- **Reachable?** `curl http://HOST:PORT/api/health` returns `{"status":"ok"}`.
- **Proxy reports 500:** check the fields in the proxy entry (see above). If it reports 502, the app is not listening on the entered address (`HOST` in the configuration, then restart the service).
- **Claude asks "Trust this folder?" in the terminal:** The folder is not entered as trusted (e.g. an existing folder or an imported one). Confirm in the web terminal; "No, exit" is marked first, switch to "Yes, I trust this folder" with the arrow keys.
- **Session does not appear in the Claude app on the phone:** Look in the terminal of the session whether Claude is still waiting for an answer, and check in the host details whether the sign-in is valid.
- **Passkey does not work or locked out:** It must be used through the domain under which it was created, not through the IP address. As a fallback on the Pi `npm run login-mode -w server -- password` (see "Sign-in … emergencies").
- **Other host "unreachable", "key missing on the host" or "fingerprint changed":** Check reachability and the SSH service, enter the app's public key in `~/.ssh/authorized_keys` (permissions 700/600), or, if the host key was changed on purpose, edit the address in the settings and confirm the new fingerprint. `npm run ssh-check -w server -- USER ADDRESS` on the Pi shows what is wrong.
- **Upload in the file explorer fails with 413 (or "Request Entity Too Large"):** The proxy limits the request size. Raise `client_max_body_size` in the proxy entry (see "Reverse proxy"). If the app itself reports "too large", `MAX_UPLOAD_BYTES` applies. If a long upload breaks off in the middle, raise the time limits of the proxy.
- **Old interface after an update:** Reload with `Ctrl+F5`.
