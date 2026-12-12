# Design

## Context

The device tab (`device-tab/device-tab.component.ts`) is Device Management's Configuration tab
limited to `tedge-dot-` types: the gateway's types with a snapshot preview on the left, repository
entries of the selected type on the right, and **Add connector file** opening
`SendToGatewayComponent` with three choices. Editing happens on the editor page
(`/ot-connectors/:id`), which edits repository entries: name, file name, device type, description
and content, saved to the repository and then sent. Registration (`register-flow.ts`,
`registration.ts`) and sending (`ConnectorOperationsService`) are tested plain modules, and so are
the editor's checks (`validation.ts`, `form-model.ts`, `toml-write.ts`, `service-name.ts`).

thin-edge.io stores a snapshot as an event whose type is the configuration type, with the file
attached; `RepositoryService.getLatestConfigurationEvent` reads the newest one. After a successful
`c8y_DownloadConfigFile`, the gateway's managed object holds `c8y_Configuration_<type>` with the
name, time and URL of the file sent (seen on thin-edge.io 2.1). Device Management's Configuration
tab doesn't read it; device profiles compare its URL.

## Goals and non-goals

Goals: the gateway's files and an editor on one tab; adding, changing and installing a file there;
each install's operations and result where the change was made; nothing new on gateways.

Non-goals: fleet features (group sends that declare files, a drift view, entry versions), which a
later change can build on the source this change records; files a gateway manages under types
other than `tedge-dot-`, which keep the documented move; reading a file before each install, since
Cumulocity is the only writer; checking the connector's log or data after an install.

## Decisions

### Layout

One card in the Configuration tab's split: the file list (connector files, then point libraries)
on the left, the editor pane on the right, stacked on narrow screens as Device Management's split
views are. The namespaces card stays below. The pane has a header (file name, configuration type,
and the views Form, TOML, Changes, History), facts (status with Sync from gateway, path, service),
the view, and a footer with the change count, Discard and Install. While an install runs, its
steps show between the header and the facts.

### One editing core for the page and the pane

The form and TOML views, the checks and their markers, the secret mask and the service-name
warning move from `ConnectorEditorComponent` into `FileEditorComponent` (`tdot-file-editor`). It
takes the kind, the text, the library catalog, whether the protocol is fixed, and whether unknown
libraries are warnings; it emits the text and the validation result. The editor page keeps its
entry fields, template choice and footer around it and behaves as before; its tests stay. The
pane wraps the same component.

### A file's state comes from what Cumulocity already has

A plain module (`gateway-files.ts`) derives each file's status from the gateway's managed object
(`c8y_SupportedConfigurations`, `c8y_Configuration_<type>`), the newest snapshot event of the type,
the newest configuration operations of the gateway (the API can't filter by type, so the newest
50 of each fragment, as the missing-file check does today), and whether the browser holds a draft:

- Written, with the send's time: the last successful send, unless a snapshot taken after it holds
  other content, which shows as Read with its time.
- Read: the newest snapshot, when no send is newer.
- Reading, Installing (with PENDING or EXECUTING), Install failed, `<n>` changes, Not on gateway
  ("Config file not found", as `missing-file.ts` decides today).

The pane shows the content the status names: the file behind `c8y_Configuration_<type>`'s URL, or
the snapshot's file. Operations update the list through `OperationRealtimeService`. Because the
state lives in Cumulocity, a reload or another browser shows a running install. A send that
finished while the tab was closed shows Written with the sent file; Sync from gateway reads it back.

The tab requests a snapshot only for the selected file when it has no content, right after an
install, and on Sync from gateway. Each request is an operation in the viewer's name, so the tab
doesn't read files nobody looks at.

### Drafts stay in the browser

Unsent changes are kept in `localStorage`, per tenant, user, gateway and type, with the content the
edit started from. They survive a reload and are dropped by Discard or a successful install, not by
a failed one. When the gateway's current content is no longer the one a draft started from (an
install from elsewhere), the pane says so and the Changes view compares the draft with the current
file. Points from a namespace scan write the draft and return to the tab with the file selected,
so the picker no longer needs the editor page for a gateway's file.

### Install is a tested flow

`install-flow.ts` runs the steps with injected platform calls, as `register-flow.ts` does, and
reports each step's state and operation id to the pane:

1. **Check**: the editor's result; errors stop. The gateway checks (below) run here too.
2. **Declare** a new type with `ConnectorOperationsService.register`; its confirmation shows the
   `[[files]]` entry, as today.
3. **Libraries**: repository libraries the file references and the gateway doesn't support,
   declared in the same edit and sent first (as the send dialog does today).
4. **Confirm** renamed or removed measurements, computed by `measurement-changes.ts` from the
   starting content and the edit. A new file has nothing to rename, so an install asks at most
   once.
5. **Send**: an unchanged repository entry goes with its own binary URL, as Device Management
   sends it; otherwise the text is uploaded (below). The step follows the operation to SUCCESSFUL
   or FAILED. When the gateway hasn't picked it up within the wait, the step stays PENDING and the
   pane says the gateway runs it when it connects: a timeout is never a failure.
6. **Read back**: a snapshot request right after the send, and its file in the pane.

The send's status is the result. After SUCCESSFUL the status is "Written" with a link to the
gateway's child devices to check the data; after FAILED the step shows the operation's
`failureReason` word for word, the read-back shows what the gateway kept, and Retry or Edit keep
the change. One install per file runs at a time. Each step links to the gateway's Control tab.

### Uploads

Uploads are binaries of type `tedge-dot-install`, as namespace files have their own type. When a
send is SUCCESSFUL or FAILED, `uploads.ts` picks, from the URLs of the gateway's
`c8y_DownloadConfigFile` operations of that type, the `tedge-dot-install` binaries to delete: all
but the last successful send's (which `c8y_Configuration_<type>` links to) and a failed send after
it. A binary of any other type, such as a repository entry's, is never deleted. A tab that wasn't
open when an operation finished cleans up the next time it sees it.

The registration list's own upload keeps being deleted after its send, but only once the send is
SUCCESSFUL or FAILED, not when the wait times out (today's code deletes it in `finally`).

### The file's source

"Replace with repository entry" and Add file's *Repository entry* remember the entry, and "Replace
with uploaded file" the file's name ("From uploaded file <name>"). A History load forgets both.
Without either, when the gateway's `c8y_Configuration_<type>` URL is that of a repository entry of
the type, the pane says "From entry <name>". A later fleet change can build a drift view on this
without new data.

### Picking a repository entry

A tenant can hold any number of entries of a type; each Save to repository adds one. So the menu
has one item, "Replace with repository entry", that opens a dialog like Device Management's own
pickers: a search by name and a list of entries, newest first, with name, device type and last
change. Picking one shows its difference to the pane's content in the Changes view's diff; Replace
loads it as a change. Add file's *Repository entry* uses the same list, without the diff.

The server does the filtering, and the list loads pages of 10 as it scrolls (`c8yFor` with load
more), instead of fetching every entry and filtering in the browser:

- the type: `configurationType eq '<type>'`; for Add file, `'tedge-dot-*'` without
  `'tedge-dot-points.*'` (`not(...)`) for connector files, `'tedge-dot-points.<protocol>.*'` for
  libraries;
- the device type as Device Management filters it: `not(has(deviceType)) or deviceType eq
  '<gateway's type>'`, and no filter for a gateway without a type;
- the search: `name eq '*<term>*'`, which ignores case;
- `$orderby=lastUpdated desc`.

### Add file

The dialog takes the kind, the name (with the path and type it gives), the protocol and the start:
*<Protocol> example* (the editor's template), *Repository entry* (entries of that kind, of the
gateway's device type or none, in the list above), *Upload a file*, *Copy from another gateway* (a
thin-edge.io gateway found by name, then those of its files of the kind that have a snapshot;
nothing is requested from that gateway), and *On the gateway*. Create puts the new file in the list
as a draft that isn't on the gateway yet. *On the gateway* declares the file and requests a snapshot
instead; without a file there, the list shows Not on gateway. A name the gateway already manages is
refused with that file's name. On the tab, a new connector file's service name follows its name when
it starts as `tedge-dot-<protocol>` or `tedge-dot-<source file name>`, and is kept otherwise.

### Checks against the gateway

Before Install, the tab loads the newest content of the gateway's other connector files (their
snapshot events or sends; no operations). A service name one of them uses stops the install and
offers `tedge-dot-<file name>`: two connectors with one service name keep knocking each other off
the broker. A device name another file uses is a warning. The library catalog adds the gateway's
managed libraries, with the points of their newest snapshot; a library none of the catalog knows
is a warning that Install asks to confirm, since a package can install libraries
(`/usr/share/tedge-dot/points.d`) that the plugin doesn't know.

The pane warns when the gateway's software list shows tedge-dot before 0.0.13, which applies a
changed file only after a restart, and when Install would declare a protocol's first library on
thin-edge.io before 2.1. It shows "Offline since <time>" from `c8y_Availability` when Cumulocity
reports the gateway as unavailable.

### Screen text

Labels, statuses and steps use few words: Files, Connector files, Point libraries; Written 10:33,
Read 09:12, Reading, Installing, Install failed, 1 change, Not on gateway; File checked, Declared,
Already declared, Sending, Read back; Add file, Reload, Sync from gateway, Discard, Install, Retry,
Edit; Kind, Name, Protocol, Start from, Create. Sentences appear only for a gateway's failure
reason and for warnings that need one.

### What goes away

The tab's repository half, its snapshot previews, **Create connector file**, the
registered-but-missing alert, and the device-tab choices of `SendToGatewayComponent`. The send
dialog stays for the OT connectors page and the editor page. The editor page keeps its `gateway`
URL context, which namespace scans still use.

## Risks

- History reaches back as far as the tenant keeps snapshot events. The last successful install's
  upload survives retention, so the current file stays available.
- Drafts live in one browser. Another browser shows the gateway's file, not the draft.
- Declaring needs the gateway online. A tab closed between declaring and sending leaves a managed
  file that isn't there yet: the list shows Not on gateway, and the kept draft installs it.
- `c8y_Configuration_<type>` is written after a successful send; the tab falls back to snapshots
  when it is missing or its file is gone.
- Software lists differ between gateways; without a readable version, the pane shows no version
  warning.
- Every edit-and-Install uploads a file, which needs the roles to create binaries; an unchanged
  repository entry doesn't. The docs list the roles per action.
