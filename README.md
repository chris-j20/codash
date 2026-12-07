# Codash

<img src="web/mark.svg" width="64" height="64" alt="">

Codash is a local dashboard for the services you run. See which projects are
healthy, open their Tailnet and local links, and start or stop configured macOS
services. The Mac menu bar gives you quick access to the same projects.

## Screenshots

Both screenshots use fictional data.

| Desktop dashboard | Mobile dashboard |
| --- | --- |
| <a href="docs/screenshots/codash-dashboard.png"><img src="docs/screenshots/codash-dashboard.png" width="700" alt="Codash dashboard with projects in two sections, health indicators, and project links"></a> | <a href="docs/screenshots/codash-mobile.png"><img src="docs/screenshots/codash-mobile.png" width="200" alt="Codash mobile dashboard showing project health and quick links"></a> |

## Run on your Mac

With Node.js 22 or later, clone the repo and start the service.

```sh
git clone https://github.com/chris-j20/codash.git
cd codash
npm start
```

Open [Codash](http://127.0.0.1:4360). Choose **Add project** from the three-dot menu
beside Settings to set up the list. Choose **Refresh** there to check again.
Click or tap a project to open its highlighted link. Codash highlights its
Tailnet link first, then Local, then its first additional link. Use **Add URL**
in the editor to add named links.
Choose **Reorder** from the list's three-dot menu, then drag a handle or
focus it and press the Up or Down arrow key. Choose **Done** when the order is
set. Codash saves the order for the dashboard and menu-bar app.

Use a project's three-dot menu to start or stop a configured service, edit,
archive, or delete it. Open **Archived projects** from the list's three-dot menu to
restore a project. Archiving keeps its settings and removes it from the
active dashboard and menu bar.

Use **Settings → Sections** to add, rename, reorder, or delete sections.
**Add section** in the three-dot menu opens the section form directly.
Tap a section heading to expand or collapse it. Codash remembers the state in your browser.
Choose a section in Add or Edit, or drag a project into it in Reorder mode.
Deleting a section moves its projects to **Unsectioned**.

Use **Settings → Appearance** to choose a color scheme and primary tint.
Codash saves these preferences in your browser.

Choose **From repository** in the editor to browse the host Mac's folders
from a browser, including over Tailnet. The picker starts in
`~/Repositories`. Open a folder and choose **Set as default** to use it
as the starting point. To allow a different location, add a `roots` array of
absolute or home-relative paths to `repositories.json` in the data directory.

Check the folders you want to add, then review their names, links, and start
scripts together. Codash looks for app titles and favicons in each checkout.
It suggests a local URL from script flags, Vite config, or a Node server's
listen port when it can read one. Choose a start script to make the project's
Start and Stop buttons available. Start creates a user LaunchAgent for that
script.

Under **Health check and additional settings**, enter a dedicated health URL
if your project has one. Codash otherwise checks the Local link, Tailnet link,
or first additional link in that order. The check runs from the Mac hosting Codash, and a green
light describes that endpoint. An unreachable endpoint shows **Offline**.
A responding endpoint that fails its HTTP check shows **Unhealthy**.

## Install in Chrome

Open Codash on localhost or through its HTTPS Tailnet URL. Use the install
icon in Chrome’s address bar or the install action in Chrome’s menu to open
Codash in its own window.

## Mac menu bar

Build the app on macOS 13 or later with the Xcode command-line tools installed.

```sh
npm run build:mac
open dist/Codash.app
```

Use the speedometer in the menu bar to see project health and click a project
to open its primary link. **Open Dashboard** takes you to project management.
The menu uses the running Codash service. If you use a custom port, set
`CODASH_PORT` when starting the service and when building the menu app.

## Service controls

Codash can control user LaunchAgents with an existing plist. **Start** loads an
agent into your logged-in GUI session. **Stop** unloads it. Set `RunAtLoad`
in the agent's plist if it should run immediately when loaded.

Create `launch-agents.json` in the Codash data directory and put the agents you
want to control in it:

```json
{
  "Example service": "/Users/example/Library/LaunchAgents/com.example.service.plist"
}
```

Restart Codash, then select the agent in the project's additional settings.
Codash will offer Start when the agent is unloaded and the monitored endpoint
is offline. Stop is available when the agent is loaded.

### Projects Hub services

If Projects Hub already manages your services, add `projects-hub.json` to the
Codash data directory and restart Codash.

```json
{
  "port": 5179,
  "projects": {
    "a98950f8-3c84-4080-8f36-21767484c7eb": "example-service"
  }
}
```

Use the Codash project ID from `/api/projects` as the key and the Projects Hub
project ID from `/api/status/local` as the value. The port must belong to a Projects
Hub instance on this Mac. The project menu shows the action available in Projects
Hub. A repository script or LaunchAgent selected in Codash takes precedence.

## Local state

The web service listens only on `127.0.0.1`. Project data and the optional
LaunchAgent file live in `~/Library/Application Support/Codash`. Set
`CODASH_DATA_DIR` to use a different directory, for example for a test run.
Run one Codash service per data directory.

## Tailnet access

To use Tailscale Serve, add `tailnet.json` to the data directory:

```json
{
  "origin": "https://your-mac.your-tailnet.ts.net:8860",
  "login": "you@example.test"
}
```

Restart Codash and point Tailscale Serve at the loopback listener:

```sh
tailscale serve --bg --https=8860 http://127.0.0.1:4360
```

Use the exact HTTPS origin published by Serve. Codash checks the Tailscale
identity and forwarded origin on every proxied request. Keep the service
on loopback and use Serve as its only proxy.

`npm test` checks the registry, HTTP health probes, Tailnet access policy, and install assets.

## Cosuite

<img src="web/cosuite.svg" width="48" height="48" alt="Cosuite icon">

Cosuite is a collection of local tools for working with AI agents.

- <a href="https://github.com/chris-j20/coop"><img src="https://raw.githubusercontent.com/chris-j20/coop/main/public/coop.svg" width="24" height="24" alt="">&nbsp;Coop</a> — Review messages and commitments, draft replies, and approve agent handoffs from a local inbox.
- <a href="https://github.com/chris-j20/coside"><img src="https://raw.githubusercontent.com/chris-j20/coside/main/src/favicon.svg" width="24" height="24" alt="">&nbsp;Coside</a> — Find and resume AI chats, read transcripts side by side, and see activity in a calendar.
- <a href="https://github.com/chris-j20/coskill"><img src="https://raw.githubusercontent.com/chris-j20/coskill/main/public/coskill.svg" width="24" height="24" alt="">&nbsp;Coskill</a> — Find, search, and read local agent skills in a Markdown library.
- <a href="https://github.com/chris-j20/cospeak"><img src="https://raw.githubusercontent.com/chris-j20/cospeak/main/static/cospeak-32.png" width="24" height="24" alt="">&nbsp;Cospeak</a> — Record live dictation, transcribe audio, and generate speech with custom voices on your Mac.
