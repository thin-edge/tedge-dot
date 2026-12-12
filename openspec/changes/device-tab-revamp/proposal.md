# Proposal

## Why

Adding one connector file to a gateway takes 12 steps on three pages today: snapshot
`tedge-configuration-plugin.toml` on the Configuration tab, add a line by hand, save it to the
repository and send it, wait on the Control tab, add a repository entry, send it from the
Configuration tab, and wait again. The plugin's OT connectors tab shortened that, but it is still
Device Management's Configuration tab: the gateway's files on one side, repository entries on the
other, and every change goes through the repository. Changing one point means editing the
repository entry on another page and sending it back.

A concept with three options was reviewed, and concept A was chosen: the gateway's files and an
editor side by side, the files always current without a fetch button, and Install showing each
operation's status. Reviewers playing a product manager, a device partner, a new customer and a
large-fleet operator then checked it; their findings are part of this change.

## What Changes

- **Files and editor side by side.** The tab lists the connector files and point libraries the
  gateway manages, each with its protocol and status, and opens the selected file in the plugin's
  editor beside the list: form and TOML views with the editor's checks, a Changes view (the edit
  against the gateway's file) and a History view (the file's snapshots). The repository half of
  the tab goes away; the repository stays one way to start a file, and the place for group sends.
- **Always current, without fetching.** Cumulocity is the only writer of these files, so the tab
  shows the last file it sent, or the newest snapshot, and says which with its time ("Written
  10:33", "Read 09:12"). It reads a file only when it has no content for it, right after each
  install, and on Sync from gateway.
- **Edit, then Install.** Changes stay marked until installed and survive a reload. Install checks
  the file, declares a new file in `tedge-configuration-plugin.toml`, installs the repository
  libraries it needs, sends the file and reads it back. Each step shows its operation's status,
  and a failure shows the gateway's reason. The send's status is the result, as in Device
  Management; the status says "Written", because SUCCESSFUL means the file was written, with a
  link to check the data.
- **Add file** asks for the kind, the name, the protocol and what to start from: the protocol's
  example, a repository entry, an uploaded file, a copy from another gateway, or the file already
  on the gateway. Nothing changes on the gateway until Install, except *On the gateway*, which
  declares the file and reads it.
- **Fewer surprises.** Install asks once when it declares a file or renames or removes
  measurements. The tab refuses a service name another file on the gateway uses, warns about
  shared device names and old tedge-dot or thin-edge.io versions, and says when the gateway is
  offline. Leaving the tab doesn't stop an install; coming back shows where it is.
- **Uploads.** An unchanged repository entry is sent with its own file. Other installs upload the
  file; the tab keeps the upload of the last successful install, which the gateway's
  `c8y_Configuration_<type>` links to, and of a failed attempt after it, and deletes the rest.
- One gateway at a time, and no Remove: group sends stay on Management, OT connectors, and
  configuration management can't delete a file on a gateway.

Not part of this change: fleet features (group sends that declare files, a view of gateways that
differ from their entry, entry versions), files a gateway manages under other types, and reading a
file before each install.

## Capabilities

### Modified Capabilities
- `device-management-ui`: the OT connectors device tab becomes a list of the gateway's files with
  an editor pane; new requirements for a file's status, editing, history, adding, installing,
  uploads and checks against the gateway.

## Impact

- `ui/` only. The editor's checks and views move into a component the editor page and the tab
  share; the tab, its dialogs and the install flow are new; `send-to-gateway.component.ts` loses
  its device-tab choices. Nothing changes on gateways.
- Docs: the OT connectors tab section of `doc/c8y-connector-files.md`, which the docs site
  publishes; a release highlight.
