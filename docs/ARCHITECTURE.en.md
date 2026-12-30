# Architecture

[Deutsch](ARCHITEKTUR.md) · **English**

Technical overview for everyone who works on the code or wants to understand it. Usage and installation are in the [README](../README.en.md).

## Overview

- **Server** (`server/`): Node.js 22, TypeScript, Fastify, SQLite (`node:sqlite`, no native module), `node-pty`. `server/src/app.ts` builds the Fastify app and also serves the built frontend (`web/dist`).
- **Frontend** (`web/`): React, Vite, TypeScript, xterm.js. Responsive for desktop and phone.
- **Way of working:** npm workspaces. tmux and `node-pty` do not exist on every development machine (for example not on Windows). Everything that depends on them sits behind interfaces (`TmuxDriver`, `SpawnPty`, `SshDeps`), so the logic can be tested with stand-ins.
- Configuration through environment variables or the file `~/.config/session-harbor.env`, see the README.

## Commands

- In the repo folder: `npm run check` (type check of both packages), `npm test` (Vitest in the server), `npm run build`, `npm start`.
- A single test: `npm test -w server -- -t "part of the test name"`.
- Development: `npm run dev -w server` and `npm run dev -w web` (Vite forwards `/api` to port 3100).
- Only with real tmux, node-pty or SSH: `npm run tmux-check -w server`, `npm run pty-check -w server`, `npm run terminal-check -w server`, `npm run ssh-check -w server -- USER ADDRESS [PORT]`.
- Administration: `npm run create-admin -w server -- NAME` (create the admin or reset the password, interactive terminal), `npm run login-mode -w server -- status|passkey|password`.
- Installation and diagnosis: `scripts/setup.sh` (one-liner-capable assistant: checks, installs what is missing after asking through apt/nvm, writes the configuration, calls `install.sh` and `deploy.sh`, shows the address and the setup code; `--dry-run` to look at it), `scripts/doctor.sh` (`npm run doctor`, checks the requirements and the state of the installation), `scripts/test-install.sh` (Docker, `test/install/Dockerfile`: a fresh Debian 12 with systemd and user `pi`, runs `setup.sh` twice and checks the result).
- Deploy on the target machine: `scripts/deploy.sh` (pull, `npm ci`, build, service restart, health check; enforces Node ≥ 22), from Windows `scripts/deploy.ps1`. First setup: `scripts/install.sh`. **Always run it in the folder of the running installation:** `install.sh` writes the folder into the service file; from another folder the service would start there with an empty database.

## Sign-in and sessions

- **First-time setup in the browser** (`setup.ts`): As long as the table `users` is empty, the server creates a setup code (format `XXXXX-XXXXX`, 10 characters from an alphabet without confusable characters) and stores it only in `DATA_DIR/setup-code` (0600); the install script shows it. `GET /api/auth/config` reports `setupRequired`, the sign-in page then shows the setup form, `POST /api/auth/setup {code, username, password}` creates the first user and signs them in. The code is consumed before the password hash (only one setup can succeed), 5 failed attempts per address lock out (no shared counter that someone could fill up), the comparison is constant-time. As soon as a user exists, the route answers with 404 and the file is deleted. `create-admin` on the machine still works.

- Everything under `/api/` except `/api/health`, `/api/auth/login` and `/api/auth/config` requires a session (`auth.ts`, onRequest hook). State-changing requests and the WebSocket handshake check the origin as well.
- Sessions: cookie `sid` (HttpOnly, SameSite Strict, Secure in production; `INSECURE_HTTP=1` drops Secure for running in a home network without HTTPS, `setup.sh` writes that into the configuration only after an explicit choice, and the start warns in the log), stored in SQLite only as SHA-256. Passwords with scrypt (`password.ts`), at least 12 characters. Lock-out: 5 failed attempts per address (and user), 15 minutes.
- Database: `data/tmux-manager.db` (or `DATA_DIR`), migrations in `db.ts` (only append at the end). `db.ts` loads `node:sqlite` through `createRequire`, because Vitest 2 strips the prefix `node:`.
- **Passkeys** (WebAuthn, `passkeys.ts`, `@simplewebauthn/server`): registration only with a session, several devices, removable individually; sign-in without a user name (discoverable credentials, user verification required). Challenges live only in memory (5 minutes, one-time, at most 200). RP ID and origin come from the checked origin header, so a passkey is valid only under the domain under which it was created (on `localhost` only with host names, never with an IP).
- **Sign-in mode** (`loginMode.ts`, table `settings`, key `login_mode`): `password` (password and passkey) or `passkey` (passkey only). It is switched only on the server with `login-mode`, never through the app. `passkey` is refused as long as no passkey exists, and ends all sessions. In `passkey` mode, sign-in, change password and password confirmation answer with 404; the fresh confirmation before the host shell then runs by passkey (`/api/auth/reauth/passkey/…`). Creating or removing a passkey then also requires a fresh confirmation (otherwise 403 `reauth`); the last passkey cannot be removed.
- **Changing the sign-in name:** `PATCH /api/auth/me` (rule `USERNAME_RE` in `users.ts`), with a fresh confirmation. Passkeys reference the user ID, so they stay valid.
- **Changing the password:** `POST /api/auth/password`, requires the current password, ends all other sessions.

## Claude Code sessions (tmux)

- Table `tmux_sessions` (not to be confused with the sign-in `sessions`), logic in `tmuxSessions.ts`, tmux access only through the interface `TmuxDriver` (`tmux.ts`, `execFile`, never through a shell; tests use `FakeTmux` from `testSupport.ts`).
- What is started is `claude --remote-control NAME` in the folder `PROJECTS_DIR/FOLDER`. `--continue` is added from the second start on and only with "resume". Existing tmux sessions that do not come from the app are never managed (same name → 409).
- "Adopt existing project": the folder must exist (otherwise 409), the first start uses `--continue`. The app never creates an existing folder anew and does not change its content.
- Newly created folders (only if the app created them itself) are entered by `trust.ts` into `~/.claude.json` as trusted (`projects[PATH].hasTrustDialogAccepted = true`, atomic, only this field; with an unexpected shape the file stays untouched). On other hosts this does not happen.
- The service runs with `KillMode=process`, so an app restart does not end the tmux server. `deploy.sh` calls `install.sh` on every deploy for this.
- Autostart: when the app starts, `autostartAll` creates missing autostart sessions. If tmux is not reachable, an error goes to the log and the app starts anyway.
- `GET /api/sessions` remembers the list of running tmux names for 3 s (`listCacheMs`). This applies only to the display: creating, starting, stopping, restarting and deleting always ask tmux afresh, so a foreign or running session is never misjudged. Do not extend this to those paths.

## Files per Claude Code session

The file explorer works in the project folder of a session (the "Files" button in the row). State: implemented locally (this Pi) and on other hosts over SSH including ZIP download; the button is locked only while the host is not reachable (status "unknown").

- `server/src/filesPath.ts`: path and name rules (`parseRel`, `parseName`, `joinRel`, `isPartName`), error type `FilesError` with codes. Pure functions without file access.
- `server/src/localFiles.ts`: `SessionFiles` for the local project folder (list, read, stat, write, mkdir, rename, remove, archive).
- `server/src/remoteFiles.ts`: the same interface for other hosts over SSH (fixed scripts, input only as quoted arguments). The host needs Linux with POSIX sh and GNU tools (`realpath`, `find -printf`/`-ignore_readdir_race`, `stat -c`, `ln -T`, `mv -T`, `head -c`, GNU `tar` for the ZIP) and `/proc`; on BusyBox hosts or without `/proc` the actions fail with `ioError`.
- `server/src/zip.ts`: ZIP writer as a stream and tar reader (`readTarEntries`). The ZIP of another host is built like this: one ssh call lists the selection (names, sizes, times, readability; the limits apply already on receipt, the idle limit per chunk), then a second call packs the files with GNU `tar`, in runs of at most 6 folders and 500 names: every folder is opened once and checked against the root through `/proc/self/fd` (Linux with `/proc` needed), and tar packs from exactly this opened folder (`-C /proc/self/fd/N`, `--no-recursion`, `--hard-dereference`, `-f -`, names with `./` in front of every name, never as an option; `TAR_OPTIONS` and `TAPE` of the host are deleted beforehand). The reader checks names, sizes and the number of entries per run. The answer of the list is bounded above (field 8 KiB, total size 64 MiB, number of finds), the list has an overall deadline, and when the stream is closed the ssh process currently running is ended immediately. Measurement on the Pi: 600 folders with one file each take about 0.75 s (before, with one tar per folder, 6.4 s). If an already opened folder or one of its parents is swapped for a symlink afterwards, that changes nothing about packing from the checked folder; a folder not yet opened is checked only when it is opened and fails with `outsideRoot` if it has meanwhile come to lead outside. The server repacks the tar stream file by file as ZIP. Fail closed: if a file changes after the list (deleted, no longer readable, different size, shortened, grown, replaced by a link or FIFO, folder no longer under the root, exit code of tar ≠ 0), the stream aborts and the directory at the end is never written. This is a deliberate difference from local (where deleted files drop out and shortened ones go into the ZIP with the bytes read): a download can be repeated, a silent data error cannot. If the browser closes the stream, tar is ended immediately.
- `server/src/filesRoutes.ts`: HTTP endpoints, allocation of slots for data streams, idle supervision, log. Configuration `maxUploadBytes` (`config.ts`, variable `MAX_UPLOAD_BYTES`).
- `web/src/Files.tsx`: the sheet with list, selection and upload display.
- `web/src/FilesDialogs.tsx`: breadcrumbs and dialogs (name, delete, move, conflict on upload).
- `web/src/useUploads.ts`: hook that works through the upload queue.
- `web/src/filesModel.ts`: pure helper functions (paths, selection, addresses, state of the queue).
- `web/src/filesApi.ts`: calls to the endpoints, upload with progress, starting a download with a pre-check.

| Route | Purpose |
| --- | --- |
| `GET /api/sessions/:id/files?path=` | content of a folder; `skipped` counts entries with invalid names |
| `GET /api/sessions/:id/files/download?path=` | one file |
| `GET /api/sessions/:id/files/archive?path=…` | ZIP of a folder or of a selection (up to 100 paths) |
| `PUT /api/sessions/:id/files/upload?path=&name=&overwrite=1` | one file as a stream (`application/octet-stream`) |
| `POST /api/sessions/:id/files/mkdir` | create a folder |
| `POST /api/sessions/:id/files/rename` | rename or move (`from`, `to`) |
| `POST /api/sessions/:id/files/delete` | delete entries (`paths`, up to 100) |

All routes require sign-in; the changing ones also check the origin. Errors come as `{error, code}` with `files.*`.

**Path safety**

- The browser sends only paths relative to the project folder. The root always comes from the database (session → host and folder), never from the request.
- `parseRel` splits the path into parts: no leading or doubled `/`, no `.` or `..`, no control characters and no `\`, at most 255 bytes per part and 4096 characters in total.
- The parents of every path are resolved part by part and must stay under the real root (otherwise 403 `outsideRoot`). The last part is never followed. Only reading and listing follow a symlink, and only if its target lies under the root; deleting removes only the link. Only files and folders go into the ZIP; symlinks, special files and hidden names are skipped.
- No silent overwriting: upload and rename fail on an existing name with 409 `files.exists`. Only `overwrite=1` replaces a file, and the frontend asks first.
- Uploads go into a file `.NAME.part-RANDOM` in the target folder and are set to their name atomically only at the end (without overwriting by `link` + `unlink`, with overwriting by `rename`, then with the permissions of the replaced file). On error or abort the partial file is deleted. The list hides files of this form.
- The root itself cannot be renamed or deleted (400 `rootForbidden`), and a folder cannot be moved into itself.

**Upper limits**

- Upload: `MAX_UPLOAD_BYTES` per file, default 200 MB. Checked at `Content-Length` and while writing (413 `files.tooLarge`).
- ZIP: at most 5000 files and 2 GiB (`ARCHIVE_LIMITS`), uncompressed ("store") and without ZIP64. This is intentional: with at most 2 GiB per ZIP, 32-bit fields suffice. It is checked before the first byte and again while packing with the real sizes.
- ZIP while someone works in the project: every file is opened only when its turn comes, and read at most up to its size at that moment. If it grows, the growth is missing; if it gets shorter, what was read counts; if it has been deleted meanwhile, the entry drops out. The ZIP stays valid but is not a snapshot of the folder.
- Downloads and ZIPs carry `X-Accel-Buffering: no`: otherwise nginx buffers up to 1 GB and then stops reading, and the idle limit ends large transfers.
- At most 6 simultaneous data streams (downloads and uploads together), above that 429 `files.busy`.
- 60 s without a byte end the transfer (idle time limit on the socket, `FILES_IDLE_MS`); the slot is freed, the partial file deleted. On other hosts the same deadline applies to the ssh process (`FILES_IDLE_MS`) and to waiting for an answer in the file layer; the short single commands (stat, mkdir, rename, writing partial steps) have 20 s like all session commands (`SESSION_CMD_TIMEOUT_MS`). Deleting several entries is a single ssh call (`removeMany`, paths over stdin, the same checks per path as for a single delete); errors in the log name the tool and the kind (never paths, addresses or keys), e.g. "tool missing on host".

**Log:** per operation the action, session, host, user, relative path, and for transfers the bytes and whether they were complete. Never contents; an abort by idle shows as a warning.

## Web terminal

- Web app (PWA): `web/public/manifest.webmanifest` (standalone, colors `#0b0b0b`, icons `icon-192.png`, `icon-512.png` and `icon-maskable-512.png`, rendered from the symbol of `docs/images/logo.png`), linked in `web/index.html`; Vite copies everything to `web/dist`, the server serves it without sign-in. Chromium recognizes the app as installable without a service worker (checked with `Page.getInstallabilityErrors`), which is why there is none: a service worker with a cache would serve old files after deploys and contradict the hint "Reload". The button "Install as an app" (`web/src/install.ts`, `useInstall`) hangs on the browser event `beforeinstallprompt`, which the module already catches when the app loads; if the button does not appear, the card shows a hint to the browser menu.
- Version: `scripts/version.mjs` (runs as the first step of `npm run build`) writes `version.json` in the repo folder (gitignored): `version` = `MAJOR.MINOR` from the field `version` of the root `package.json` (by hand) plus PATCH = `git rev-list --count HEAD`, plus `commit` and `builtAt`. Without Git or in a shallow clone the number is unknown, then `MAJOR.MINOR.0-dev`. Vite sets the file as `__APP_VERSION__` into the frontend (`web/src/version.ts`), the server reads it at start (`versionInfo.ts`) and returns it behind the sign-in as `GET /api/version`. The frontend asks for it at start, on returning to the tab and every 10 minutes, and shows "Reload" if the commit of the server does not match that of the loaded page. MAJOR.MINOR is raised in `package.json` (also in `package-lock.json`, root entry) when a larger feature is done.
- Display name of a session: column `tmux_sessions.display_name` (migration 8, NULL = tmux name), `PATCH /api/sessions/:id` with `{displayName}` (at most 60 characters, no control characters, empty or null resets; code `sessions.displayNameInvalid`). The identifier stays the tmux name (start, terminal, autostart, resume use it). Frontend: `sessionLabel()` in `useSessions.tsx` everywhere a name is shown; `RenameSession.tsx`. The backup contains `displayName` as an optional field (version stays 1).
- Disconnect: In `TerminalView` and `HostShell`, "Disconnect" tears down the `TerminalCore` (WebSocket closed) and sets a lock against automatic reconnecting until "Reconnect" is pressed.
- WebSocket `/api/sessions/:id/terminal` (`terminal.ts`), behind sign-in and origin check. Per connection `node-pty` starts `tmux -u attach-session -t =NAME`; closing ends only this tmux client.
- Protocol: server → browser raw text; browser → server JSON `{type:"input",data}` or `{type:"resize",cols,rows}`, anything else closes with 4400. Own close codes: 4401 (not confirmed), 4404 (unknown), 4409 (not running), 4410 (host not reachable), 4429 (too many terminals, max. 8). The common core of terminal and shell is in `ptyBridge.ts`, in the frontend in `TerminalCore.tsx`.
- `web/vite.config.ts` sets `build.target: "es2022"` because of `@xterm/xterm` 6.0.0 (with es2020 a `ReferenceError` arises in `InputHandler.requestMode`, xtermjs/xterm.js#5800). Do not revert it as long as xterm 6.0.0 is in use.
- Frontend: `TerminalView.tsx` (xterm.js, reconnecting with backoff, key bar with a Ctrl toggle). xterm starts only after JetBrains Mono has loaded, because it measures the character width when opening.

## Hosts and SSH

- Table `hosts` (name, address, port, user, `known_hosts`, project folder, Claude path), logic in `hosts.ts`, SSH basics in `ssh.ts` (input validation, pure function `sshArgs`, fingerprint, replaceable `SshDeps`, tests with `FakeSsh`, never a real ssh in tests). The local host has the ID `pi`.
- Key pair of the app: `DATA_DIR/ssh/id_ed25519` (ed25519, no passphrase, 0600), created when first needed. known_hosts per host under `DATA_DIR/ssh/known_hosts/ID`, written from the database. Key material of hosts never comes from the browser: when adding, the server fetches the keys itself and stores them only if the confirmed fingerprint is among them.
- ssh always with `-F /dev/null`, `IdentitiesOnly`, `IdentityAgent=none`, `StrictHostKeyChecking=yes`, `BatchMode=yes`, without agent and X11, target after `--`. Address only IPv4 or DNS name.
- Check of a host (`GET /api/hosts/:id/info`, 5 s cache): one ssh call `sh -s` with a fixed script over stdin; `connection`: `ok | unreachable | hostkey | auth`. From `claude auth status --json` only `loggedIn` and `loginExpiresAt` are taken over (`parseLogin` in `host.ts`).
- Sessions on other hosts: everything that depends on the host is in a `SessionTarget` (`sessionTargets.ts`: tmux driver, Claude path, creating folders, command for `tmux attach`). Other hosts use `sshTmuxDriver`: all commands through `ssh … HOST 'COMMAND'`, every value put in single quotes with `shq`. Sessions on other hosts only if the host is reachable and tmux and Claude Code are installed. A slow or dead host does not slow the list (`remoteListWaitMs`, status `unknown`).
- Editing a host: if address or port change, the server requires a confirmed fingerprint (409 `fingerprintRequired`). The project folder can be changed only as long as the host has no sessions in the app. The local host is editable too (name, project folder, Claude path; values live in `settings` and take precedence over `PROJECTS_DIR`/`CLAUDE_BIN`, `localHost.ts`).

## Host shell

- WebSocket `/api/hosts/:id/shell` (`shell.ts`). Locally `node-pty` starts the login shell of the app user, on other hosts `ssh -tt`. The person must have confirmed again beforehand (5 minutes, only in memory per session); otherwise close code 4401. At most 4 shells at the same time. The log contains only opening and closing (host, user, address, duration, bytes), no input.

## Backup and host display

- `backup.ts`: `GET /api/config/export?host=ID` returns a JSON file (`format: tmux-manager-config`, `version: 1`; only name, folder, autostart, resume per session), `POST /api/config/import?host=ID` creates sessions from it. Nothing is overwritten or started, names from the database or from running tmux are skipped.
- `host.ts`, `GET /api/host`: tmux and Claude Code (version, path), Linux user, sign-in status of Claude (`execFile`, 10 s time limit; only `loggedIn` and `loginExpiresAt`). The result is cached for 5 s, dependencies replaceable through `HostDeps`.

## Docker management

The "Docker" tab of a host (only where Docker is usable) creates test containers from templates and manages them. Server: `dockerTemplates.ts`, `dockerDefaults.ts`, `dockerOptions.ts`, `dockerRun.ts`, `dockerDriver.ts`, `dockerJobs.ts`, `docker.ts` (routes); frontend: `HostDocker.tsx`, `dockerApi.ts`, `dockerJobsStore.ts`, `dockerView.ts`, the "Docker" area in the settings.

- **Templates** are shared by all hosts and stored in `settings` under the key `docker_templates` (JSON, validated and cleaned on read and write). Without an entry the default templates from `dockerDefaults.ts` apply (`pi-os`: a rebuild of Raspberry Pi OS Lite with systemd, titled "SessionHarbor", with port 3100 for the app; `client-host`: Debian with sshd, SSH only; `server-os`: like `pi-os` but SSH only). "Reset" deletes the key.
- **Marker:** every container of the app carries the labels `com.sessionharbor.managed=true` and `com.sessionharbor.template=ID`. In addition every deploy sets `com.sessionharbor.job=JOB-ID` (cannot be overridden through extra options, `-l`/`--label` are blocked, the preview shows it as `JOB-ID`); only this lets the cleanup after a failed `docker run` recognise its own half-created container. After a name conflict in `run` (`docker.nameTaken`) nothing is cleaned up. The label is only a marker: anyone with Docker access can put it on any container. So stop, restart and remove re-check the marker freshly with `docker inspect --type container` right before the action and then act only on the full container ID Docker returns (never on the text from the browser). Containers without the marker show no buttons in the list; actions on them return 403 `docker.notManaged`.
- **Transports:** `DockerDriver` (`makeDockerDriver`) sits on `DockerLow`, which runs `docker ARGS`: `localDockerLow` through `execFile`, `sshDockerLow` through `ssh … HOST docker …` with every argument passed through `shq`. No shell ever runs a composed string; input for containers (password, key) goes through stdin, never into arguments. Tests replace everything with `FakeDockerLow`/`FakeDocker`; Vitest never starts Docker.
- **Free-text options** (`extraOptions` of a template): `parseExtraOptions` splits without a shell (whitespace separates, `'…'` and `"…"` group, no escape character) and checks every flag against `DOCKER_RUN_FLAGS`, the table of all `docker run` options (Docker 29.x, long and short form). Anything not in the table is rejected (`docker.badOption`), also abbreviations. `BLOCKED` holds what the app sets itself (name, `-d`, `--rm`, `-i`, `-t`, `--restart`, `-p`/`-P`, `-e`/`--env`/`--env-file`, labels, `--cidfile`). Everything else is allowed, but only flags in the explicit list `HARMLESS` (effective only inside the container) count as harmless; every other flag, also any added to the table later, is `dangerous` (fail-closed). For `--network`, `--userns`, `--cgroupns`, `--cgroup-parent` only a plain name is harmless (not `host`, CSV forms or `container:ID`), and any value containing `docker.sock` is dangerous. Before a deploy the UI shows the full command (display only) and warns about `dangerous` options and ports with `bind: all`.
- **Ports:** `bind: local` publishes only on `127.0.0.1`, `bind: all` on all interfaces of the host; Docker picks the host port, which is read afterwards.
- **Deploy job** (`dockerJobs.ts`, `POST /api/hosts/:id/docker/deploy` returns a job ID, `GET /api/hosts/:id/docker/jobs/:jobId` the state; the command preview comes from `POST /api/hosts/:id/docker/preview` and appears only in the deploy dialog): name free? → build (`docker build -`, Dockerfile over stdin) or `docker pull` (image templates are pulled before every start) → `docker run -d` → host ports → with `passwordUser` a 20-character random password through `docker exec … chpasswd` (stdin), with `sshKeyUser` the app's public key into `authorized_keys`. If anything fails after the start, the new container is removed again. The password lives only in the job's memory, is delivered once on the first fetch of the finished job and then deleted; it is never in the database, log or arguments. At most one job per host and template runs. `--platform` in the options applies only to `docker run`: build and pull fetch the host's platform. The same holds for `--pull always` on image templates: the separate `docker pull` ignores it, so `docker run` pulls again, under the 30 s limit of the other calls. The retention time (10 minutes) counts from the end of a job; running jobs are never swept. If `docker run` fails or times out, the job removes a left-over container of the same name, but only if Docker confirms the marker, the template ID and exactly this job's job label (never after a name conflict).
- **Limits:** jobs expire after 10 minutes (running ones never), at most 200 jobs, at most 2 builds/pulls at the same time (up to 4 more wait, beyond that the job ends with `docker.busy`), the container list is cached for 3 s (changing requests clear it); build/pull take at most 15 minutes in total (then `docker.timeout`).
- **Confirmation:** a fresh confirmation (`common.reauth`, 403) is required to save templates, reset templates, deploy and remove. Stop and restart do not need it.
- **Frontend:** one-time passwords sit only in an in-memory queue (`dockerJobsStore.ts`); `sessionStorage` holds only job IDs so a reload resumes polling. Signing out and a 401 clear both.
- **Security:** Docker access is root access on that host (a user in the group `docker` can start a container with the host's whole file system). The template `pi-os` is deliberately privileged (systemd needs cgroups) and usable by everyone who is signed in (the operator's decision). Mitigations: changing templates and deploying need a fresh confirmation, free-text options pass through the table with block list and fail-closed rating plus a warning, no shell, actions only on containers with a freshly checked marker, password shown once and never stored.
- **Only on the Pi:** `npm run docker-check -w server` (real driver with a throw-away container `check-PID`; it cleans up leftovers of earlier runs first).

## Docker image of the app

Second installation path next to `setup.sh`: `Dockerfile`, `compose.yaml`, `.github/workflows/docker.yml` (builds `amd64` and `arm64` on every release, pushes to ghcr.io and, if the secrets `DOCKERHUB_USERNAME`/`DOCKERHUB_TOKEN` are set, to Docker Hub). The image contains neither Claude Code nor tmux. `LOCAL_SESSIONS=0` turns off sessions on the app's own machine (create and import answer 409 `sessions.localDisabled`, list and autostart never ask local tmux, the interface hides them). `TRUSTED_PROXIES=none` is preset because the Docker network would otherwise count as a trusted proxy. Data lives in the volume `/data`. Smoke test: `test/docker-app/smoke.sh`.

## Palette and clipboard

- **Palette:** table `palette` (per user, order in `position`), `server/src/palette.ts` with `GET /api/palette` and `PUT /api/palette` (replaces the whole list atomically; at most 100 entries, label up to 60 and text up to 2000 characters, control characters other than tab and line break are rejected because they would act like key presses when inserted). Frontend: `PaletteSheet.tsx` (sheet in the terminal), `PaletteEditor.tsx` (management in the settings), `paletteApi.ts`, `paletteEdit.ts` (pure helpers). The texts are stored unencrypted in the database; keys and passwords do not belong there.
- **Clipboard in the terminal:** `ClipboardSheet.tsx` and the key bar in `TerminalCore.tsx`. "Copy text" shows the screen text for selecting (wrapped lines are joined, `terminalGestures.ts`), "Paste" sends text through `term.paste`. A vertical swipe becomes mouse-wheel events as soon as tmux requests the mouse.

## Frontend

`main.tsx` (sign-in state, chooses the screen), `router.ts` (addresses after the `#`), `useSessions.tsx` and `useHosts.tsx` (shared lists), `Shell.tsx` (sidebar on the desktop, tab bar on the phone), `HostScreen.tsx` (tabs of a host), `TerminalView.tsx`, `Login.tsx`. Fonts (Manrope, JetBrains Mono) come through `@fontsource` from the bundle, not from a third party. Blur (`backdrop-filter`) only on large surfaces, the terminal area stays opaque. The status is always also shown as text.

**Sidebar** (`Shell.tsx`, styles in `styles.css`): Dashboard, the categories "Hosts" and "Claude Code" (icon, title, arrow, `GroupHead`; entries with a small dot, green for "running" on sessions), Settings and Profile at the bottom. Collapsed (`.shell.rail`, Ctrl+B or the handle on the edge, choice in `localStorage` under `sh-nav-rail`, by itself below 1100 px) one icon per area remains and no entries are drawn; a click on a category icon expands the bar and opens the category. The hover hints (`data-tip`) sit above the content: the sidebar has `z-index: 30` (below dialogs with 50), because glass surfaces and the terminal in the content form their own layers. On the phone the tab bar marks "Claude Code" also on the Sessions and New tabs of a host.

**Buttons** (`.btn` in `styles.css`): glass look with a soft surface, inner light and a hover effect (lift, brighten, shadow; without animation with "reduce motion"), variants `btn-primary` (lime), `btn-danger`, `btn-ghost`, `btn-icon`. Icons come from `BtnIcon.tsx` (`<Ico name="…" />`, stroke icons with `currentColor`, purely decorative). In the headers of terminal and shell, and for the "Files" button of the session row, the phone shows only the icon (`.btn-label` is hidden there, the name stays as `aria-label` or `title`).

**App icons:** `web/public/` contains `favicon.png`/`favicon.ico` and `icon-192.png`/`icon-512.png` with a transparent background, `apple-touch-icon.png` likewise (iOS puts black behind it) and `icon-maskable-512.png` with a dark background (`#0b0b0b`), because Android otherwise puts white behind the icon. The addresses in `index.html` and `manifest.webmanifest` carry `?v=N`; with new icons raise N so that browsers and installed apps load them anew.

Terms in the interface: What the app starts is called a **Claude Code session**, "Shell" is the host terminal; tmux appears only in the host details and as a hint when it is missing.

## Languages

The interface is bilingual (English and German). Comments and tests are in German. The documentation exists in both languages: `README.md`/`README.en.md`, `CHANGELOG.md`/`CHANGELOG.en.md`, `CONTRIBUTING.md`/`CONTRIBUTING.en.md`, `SECURITY.md`/`SECURITY.en.md` and this file/`ARCHITEKTUR.md`. Whoever changes one changes the other.

- Dictionaries: `web/src/locales/en.ts` (template, defines the keys) and `de.ts`.
- `web/src/i18n.ts` chooses the language: stored choice (`localStorage`, key `lang`), otherwise browser language, otherwise English. `LanguageContext.tsx` provides `useT()`; every component with visible text calls it.
- `web/src/errors.ts`: `describeError` (show server errors), `hintText` (hints of the host check) and `codeText`.
- Server errors have the form `{error, code, params?}` and are sent through `sendError` (`server/src/errors.ts`); `error` is the English fallback text, `code` the key `err.<code>` in the dictionary, `params` fills placeholders. The hints of the host check carry a `hintCode`, the English `hint` stays as a fallback.
- Tests: parity of the dictionaries (`locales.test.ts`), completeness of the error codes and hints, and `germanText.test.ts` (no German text in the source files of `web/src`).
- Rule: New texts always go into both dictionaries.

## Known limitations

- Without a reachable tmux, `GET /api/sessions` returns 500 and the interface then shows "loading …" permanently.
- The installation guide has been tried on Raspberry Pi OS (Debian 12, aarch64), not on other distributions.
- Pi scripts (`create-admin`, `login-mode`, `ssh-check`) and server logs stay German; `ssh-check` prints the English `hint`.
- Sessions on other hosts are tested with stand-ins, only partly against real hosts.
- Files on other hosts: if the ZIP stream breaks off after the first bytes (file changed while packing), the probe cannot see that beforehand; the browser then reports a failed download, and the hint for it (`files.zipHintRemote`, below the action buttons of the files sheet, only for sessions that are not on the Pi) advises downloading again.
- Files, TOCTOU: Node has no `openat`. Between the check and the access another process can swap a path. This can be exploited only by a process of the same Linux user, which has the same rights anyway; `O_NOFOLLOW` when reading narrows the window.
- Files: After a crash of the server in the middle of an upload, or an ssh connection torn down during the upload (the cleanup needs the same host), a `.NAME.part-…` file remains. It is invisible in the list and has to be deleted by hand.
- Files: The pre-check of a download is a full `GET` that the frontend aborts after the headers; then the actual download starts. So a ZIP selection is traversed twice, and pre-check and download each occupy one of the 6 slots for data streams.
- Files: The explorer has not yet been checked on a real phone (only in a desktop browser).
