# HFD local server — stability, startup and port-conflict guide

This guide covers the "This site can't be reached" problem at `http://127.0.0.1:3000` and the guarded launcher added to the project.

## 1. What was actually wrong

The website is a plain Node.js HTTP server. Before this fix it had:

- no process-level handlers for uncaught exceptions or unhandled promise rejections, so a single unexpected error could terminate Node and leave the browser with "This site can't be reached";
- no duplicate-instance protection; starting a second copy produced an unhandled `EADDRINUSE` stack trace and exited;
- no graceful shutdown handling for `SIGINT`/`SIGTERM`;
- no request-level error boundary, so a rejected route could become an unhandled rejection;
- no static-file stream error handler;
- no health/diagnostic command to show whether the server, port, Supabase client and dependencies were healthy;
- an implicit wildcard listen address instead of an explicit local host.

The recurring symptom has two common triggers:

1. **The local Node process is no longer running.** This happens after closing the terminal, signing out, restarting Windows, or a crash. A local server does not survive those events by itself.
2. **A second instance was started while the old one still owned port 3000.** Node printed `EADDRINUSE` and the new window closed, while the old process may also have been stopped, leaving nothing on the port.

The fix addresses both: startup is now guarded and duplicate-safe, and the diagnostics explain what is happening instead of failing silently.

## 2. Daily commands

The project can be moved to another drive or folder. The server resolves its project root from `server/app.js`, so the old `C:\Users\Menag\Downloads\...` location is no longer used.

The easiest way to start it: double-click **`start-hfd.cmd`** in the project root. It switches to its own folder automatically, installs missing dependencies, and starts the server, so it works from the new path without editing anything.

Or open PowerShell and run:

```powershell
cd "M:\HDF\Website-files\Final-HFD\HFD-Database-Driven-Fixed\HFD"
npm start
```

The launcher now **opens the site automatically** in the default browser at **http://127.0.0.1:3000**. If the server is already running, it reports the existing PID and still opens the site instead of starting a duplicate. Set `HFD_NO_BROWSER=1` in `server/.env` (or the environment) to start it without opening a browser.

`npm start` is safe to run more than once. If HFD is already running it reports the existing PID and exits without starting a duplicate.

Stop the server:

- press `Ctrl+C` in the server terminal, or
- run `npm run stop` from another terminal.

`npm run stop` only stops a listener that identifies itself as HFD through `/api/health`. It refuses to kill an unrelated program.

## 3. Diagnostics

```powershell
npm run doctor
```

It reports:

- project root and current directory;
- Node version and platform;
- configured host and port;
- whether `server/.env` exists (never prints secret values);
- which expected environment keys are present;
- whether `node_modules`, `@supabase/supabase-js` and `sharp` are installed;
- whether the port is free;
- whether the listener is HFD, its PID, uptime and Supabase readiness;
- the next commands to run.

The health endpoint is also available directly:

```text
http://127.0.0.1:3000/api/health
```

## 4. Port 3000 conflicts

If port 3000 is occupied, the launcher:

1. asks `http://127.0.0.1:3000/api/health` whether the listener is HFD;
2. if it is HFD, reports the existing PID and exits successfully;
3. if it is another application, identifies the owning PID and process name;
4. prints a clear message and exits with code 1;
5. **never terminates an unrelated process.**

To resolve a conflict:

```powershell
npm run doctor
```

Then either close the unrelated application, or choose a free port in `server/.env`:

```env
PORT=3001
```

After changing the port, open `http://127.0.0.1:3001`.

## 5. Configuration

`server/.env.example` now documents:

```env
PORT=3000
HOST=127.0.0.1
HFD_NO_BROWSER=0
```

- `HOST=127.0.0.1` keeps the site local and is the safe default.
- `HOST=::` listens on IPv4 and IPv6 (dual-stack). Use this if `http://localhost:3000` fails while `http://127.0.0.1:3000` works, because Windows resolves `localhost` to IPv6 `::1` first. It also exposes the site to other devices on the LAN.
- `HOST=0.0.0.0` exposes it to other devices on the LAN using IPv4 only. Only use it deliberately.
- The browser always opens `http://127.0.0.1:<port>` on this computer, never the wildcard address.
- `HFD_NO_BROWSER=1` keeps the launcher headless. `CI`, `NODE_ENV=test` and the Node test runner also disable auto-open.
- Existing environment variables override `server/.env`, so a temporary run is possible:

```powershell
$env:PORT=3100
npm start
```

## 6. What the hardened server does

- Resolves the project root from the server file location, not the shell's current directory.
- Loads `server/.env` before reading `PORT`/`HOST`.
- Listens on an explicit host (default `127.0.0.1`).
- Opens the local site in the default browser after a successful start (or when an HFD instance is already running), unless `HFD_NO_BROWSER=1`, `CI`, a test environment or a headless machine prevents it.
- Logs startup with timestamp, PID, project root, host, port and Node version.
- Handles `SIGINT` and `SIGTERM` with a graceful shutdown and an 8-second force-close fallback.
- Logs uncaught exceptions and shuts down with a non-zero code instead of continuing in an unknown state.
- Logs unhandled promise rejections and keeps serving, because they are usually isolated to one request.
- Wraps every request so a thrown/rejected route becomes a logged HTTP 500 instead of a crash.
- Handles malformed HTTP requests and static-file stream errors.
- Logs errors with secret values redacted.
- Does **not** silently auto-restart a crashing process. A crash is reported so the real cause can be fixed.
- Keeps `createServer()` exported, so the automated test suite still starts the app on random ports.

## 7. Why a local server still stops sometimes

A locally hosted Node process stops when:

- the terminal is closed;
- Windows signs out or restarts;
- the process crashes because of a code or dependency problem;
- the machine sleeps and the network stack is reset (usually the process survives, but the browser connection does not).

For **permanent public availability**, deploy the same project to a hosting provider. A local server is appropriate for development and owner-side testing, not as an always-on public website.

## 8. Troubleshooting checklist

| Symptom | Check | Action |
| --- | --- | --- |
| "This site can't be reached" | Is the server terminal still open? | Run `npm start`. |
| Server window closed after starting | Did it print `EADDRINUSE` or a fatal error? | Run `npm run doctor`; stop the old HFD instance with `npm run stop` or close the other app. |
| `npm start` says HFD already running | An HFD PID was reported | Open `http://127.0.0.1:3000`; this is normal. |
| Port used by another app | `npm run doctor` shows the PID/process | Close that app or change `PORT` in `server/.env`. |
| `Cannot find module` | `npm run doctor` says dependencies are missing | Run `npm install` in the project folder. |
| Site loads but products/orders fail | Health output says Supabase is not configured/ready | Check `SUPABASE_URL` and `SUPABASE_SECRET_KEY` in `server/.env`, then restart. |
| Server crashed | Read the `[HFD] [FATAL]` log line | Fix the reported cause; the process intentionally does not restart itself. |

## 9. Validation performed

- Reproduced the original duplicate-start failure: `node server/app.js` exited with an unhandled `EADDRINUSE` stack trace.
- Verified the guarded launcher starts on `127.0.0.1:3000` and reports a healthy `/api/health` response containing `service: "hfd"`, PID and uptime.
- Verified a second `npm start` reports the existing PID and exits without a second listener.
- Verified `npm run doctor` reports config, dependencies, PID and health.
- Verified `npm run stop` stops only the verified HFD listener and frees the port.
- Verified an unrelated HTTP server on a test port is detected, reported with its PID, and **not** terminated.
- The server implements `SIGINT`/`SIGTERM` graceful shutdown with an 8-second force-close fallback; `Ctrl+C` uses that path.
- Verified a thrown route error is converted into a logged HTTP 500 without terminating the process.
- `npm test`: **49/49 pass**, including new server-stability tests.
- `node --check` passes for the modified server files.
