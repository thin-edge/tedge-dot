### A gateway's files and an editor side by side on the OT connectors tab

The **OT connectors** tab in Device Management now lists the gateway's connector files and point
libraries next to an editor. Select a file, change it in the form or as TOML, and **Install** it:
the tab sends it, reads it back, and shows each step with its operation. A repository entry is no
longer needed to change a gateway's file.

- Each file shows what Cumulocity already knows: **Written** after the last install, **Read** from
  the newest snapshot, **Install failed** with the gateway's reason, or the number of unsent
  changes. *Get snapshot* is gone; **Sync from gateway** reads a file again.
- Unsent changes stay in the browser over a reload until you install or discard them. **Changes**
  shows them against the gateway's file, and **History** lists the file's snapshots to view or
  load.
- Install declares a new file first, sends the libraries the file needs, and asks once before it
  changes anything, also about renamed or removed measurements. It checks service and device names
  against the gateway's other files.
- **Add file** starts from a protocol example, a repository entry, an upload, a file on another
  gateway, or a file already on the gateway. It replaces the *Add connector file* choices.
- Edited files are uploaded as binaries of type `tedge-dot-install`. The tab deletes a file's older
  uploads after each send, keeping the current one and a failed one after it.

See [The OT connectors tab](https://github.com/thin-edge/tedge-dot/blob/main/doc/c8y-connector-files.md#the-ot-connectors-tab).
