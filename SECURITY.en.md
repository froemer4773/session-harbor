# Security

[Deutsch](SECURITY.md) · **English**

## What the app is

SessionHarbor gives you access, through the browser, to a **shell** and to **Claude Code** on your machines, and on further hosts over SSH. Anyone who gets past the sign-in effectively has the rights of the app user on every host that is set up. Operate the app with that in mind.

## Recommendations for operation

- **Run it behind HTTPS only** (reverse proxy with a certificate, WebSockets forwarded). Do not open the app port to the internet, only the proxy. The exception is `INSECURE_HTTP=1` (see the README): running without HTTPS only in a trusted home network, knowing that the password and the session travel unencrypted there and that passkeys do not work.
- **Switch to "passkey only" after setup** (`npm run login-mode -w server -- passkey`) and create at least two passkeys on two devices. Then there is no password left on the outside that could be guessed. Details and emergency routes are in the README.
- **Never run the app as root.** It does not need root rights. Allow the app user only what it needs for its work.
- Set `ALLOWED_ORIGIN` to the public address.
- Protect the app's key pair (`data/ssh/`) and the database (`data/tmux-manager.db`): they contain credentials and host keys. Keep them out of the repository and out of shared storage, and do not back them up without encryption.
- On other hosts, enter the app key only for a user with limited rights, and delete it from `authorized_keys` when you remove a host.
- Additional protection (VPN, IP restriction on the proxy, access protection on the proxy) is explicitly a good idea.

## Built-in protections

All endpoints except `/api/health`, `/api/auth/login` and `/api/auth/config` require a session. State-changing requests and the WebSocket handshake check the origin. Sessions are stored only as a hash in the database, passwords with scrypt. Lock-out after 5 failed attempts. The host shell asks for a fresh confirmation (valid for 5 minutes). SSH uses only the app key, confirmed host keys (`StrictHostKeyChecking=yes`) and never a shell in between for the app's commands. tmux and Claude are started without a shell, and input is validated strictly. The log never contains terminal input. Technical details: [docs/ARCHITECTURE.en.md](docs/ARCHITECTURE.en.md).

## First-time setup

As long as there is no user yet, the setup in the browser asks for a **setup code** that only the person with access to the machine can see (output of the setup script, or the file `data/setup-code`). Someone who finds the address of a freshly installed app therefore cannot make themselves the admin. Do not share the code and finish the setup promptly; afterwards that route is switched off.

## Deliberate trade-offs

- **Terminal of a Claude Code session:** It does not ask for a fresh confirmation, unlike the host shell. But commands can be run in it (and Claude Code itself runs commands). Whoever takes over a signed-in session therefore effectively has shell rights. Protection: passkey requirement, HTTPS, short sessions, signing out closes open terminals.
- **Managing passkeys:** In "password" mode no fresh confirmation is needed for it, in "passkey only" mode it is. Anyone who uses only passkeys anyway is better protected this way.
- **Adding and changing hosts** (address, user, Claude path) requires a fresh confirmation by passkey, because it can be used to steer commands on the hosts.
- **Lock-out:** 5 failed attempts per address and user and 20 per user name in total, 15 minutes each. This protects against guessing, but can also block a user's password sign-in for a while. Passkey sign-in is not affected.
- **File explorer:** It works only inside the project folder of a session. The browser sends only paths relative to it, the root always comes from the database, every path part is checked and resolved (no `..`, no symlinks leading out of the folder), and nothing is overwritten silently. Still, anyone who is signed in can read, replace and delete the project's files there, much like in the terminal. On other hosts this runs over SSH with fixed scripts.
- **Palette:** The palette texts are stored unencrypted in the database. Do not store keys or passwords there.
- **Client address:** Behind a reverse proxy the app trusts `X-Forwarded-For` only from addresses in the local network (`TRUSTED_PROXIES`). Do not open the app port to the internet.

## What was reviewed, and what that does not mean

State as of December 2026, all with tools (AI-assisted), not a penetration test by specialists:

- **Security audit skill by Cloudflare, three runs.** Run 1 (overview, commit `b77c305`): no finding rated medium or above. Run 2: the file layer for remote hosts (all shell scripts, tar reader, ZIP) and the Git history for credentials and personal details, no vulnerability. Run 3 (full run, ten hunters, one per subsystem, four validators): five findings, none rated high or above, one medium (remote folder list without a limit), two low (sign-in load without an account, passkey challenges), two informational. All fixed in version 1.1.120. The run was not repeated after the fixes.
- **Strix, external test against the running instance (version 1.1.111).** Overall risk low, no exploitable vulnerability. Notes about missing security headers and a limit for `POST /api/auth/passkey/login/options`: both implemented since 1.1.126. The write paths behind the fresh confirmation were not tested.
- **Claude Code Security Review of the whole app** (not only a diff): no finding with high confidence. Read: server, sign-in, passkeys, SSH, file explorer, scripts and the patterns in the frontend; `remoteFiles.ts` only up to line 600 and `zip.ts` not (both are covered by run 2). Two notes below the reporting threshold are already stated above under "Deliberate trade-offs": managing passkeys in "password" mode without a fresh confirmation, and the terminal of a Claude Code session (and the file explorer) without a repeated confirmation.
- **Dependencies:** `npm audit --omit=dev` reports 0 vulnerabilities.

**Not reviewed** were the behavior behind a real reverse proxy and CDN (except the Strix test), real passkey devices, the security of the remote hosts themselves, and anything only human penetration testers notice. Such reviews are no proof of freedom from errors.

## Reporting a vulnerability## Reporting a vulnerability

Please **do not** open a public issue. Use "Report a vulnerability" under the *Security* tab of the GitHub repository (private report). Describe what you found, how to reproduce it and which version is affected. A reply can take a few days; there is no commitment to deadlines or rewards.

## Liability

The software is provided without warranty, as described in the [license](LICENSE).
