# Managing connector files from Cumulocity

The Device Management plugin in [ui/](../ui/) keeps tedge-dot connector files and point
libraries in Cumulocity's configuration repository, checks and edits them in one place, and
installs them on thin-edge.io gateways through configuration management. Nothing has to be
installed or changed on the gateways.

## Requirements

- Cumulocity with Device Management 1025.
- Gateways with thin-edge.io 2.x and tedge-dot 0.0.13 or later. Earlier tedge-dot releases do not
  apply a changed file on their own; they need a reload after each update, for example the
  `config_update` workflow step the OPC-UA solution blueprint uses.
- These roles, which are the ones the platform asks for:
  - Adding an entry, also with *Save to repository* on the OT connectors tab: inventory admin or
    inventory create, or managed-object admin or create together with binary admin or create.
    Without them, the OT connectors page hides *Add*, *Upload* and *Duplicate*, and the tab hides
    *Save to repository*, as Device Management hides *Save to repository* on a snapshot.
  - Changing or deleting an entry: inventory admin or managed-object admin, or owning the entry.
  - Sending to a gateway, and installing or reading a file on the OT connectors tab: device control
    admin, or admin rights on the device through an inventory role. Adding a file the gateway does
    not have yet, and installing a changed file, also upload a file: inventory admin or create, or
    binary admin or create. The tab deletes a file's earlier uploads where you may delete them:
    inventory admin or managed-object admin, or owning the upload.
  - Sending to a group: bulk operation admin.

  The other actions stay visible, as in Device Management; the platform refuses what a user may
  not do, and the plugin shows its message.

## Installing the plugin

1. Download `tedge-dot-ui_<version>.zip` from the
   [release](https://github.com/thin-edge/tedge-dot/releases).
2. In Administration > Ecosystem > Extensions, add the zip.
3. Add the plugin to the Device Management application you use. Plugins go into a custom
   application: if your tenant runs the built-in Device Management, create a copy of it first.

To update the plugin, add the new zip as a new version in step 2. The application keeps the
version it has until you upgrade the plugin: in Administration > Ecosystem > Applications, open
the application, go to Plugins, and upgrade OT connectors.

## How files are named

A connector file `/etc/tedge/plugins/ot/<name>.toml` is the configuration type
`tedge-dot-<name>`. Names use letters, digits, `.`, `_` and `-`, and start with a letter or a
digit. The OPC-UA solution blueprint declares `opcua-pump.toml` as `tedge-dot-opcua-pump`, so its
gateways show up as they are.

A point library `/etc/tedge/plugins/ot/points.d/<protocol>/<name>.toml` is the type
`tedge-dot-points.<protocol>.<name>`, for example `tedge-dot-points.modbus.acme-meter`. Connector
file names may not start with `points.`, so the two kinds never share a type.

## OT connectors in the Management menu

The page lists the configuration repository entries whose type starts with `tedge-dot-`: connector
files first, point libraries in a second list (see [Point libraries](#point-libraries)).

- **Add connector file** opens the editor with a starting point for a protocol. Give the entry a
  name, the file name it gets on gateways, and optionally a device type. The service name
  follows the file name, `tedge-dot-<file name>`, until you set another one: the starting points
  use `tedge-dot-<protocol>`, the name of the packaged example file, and two connectors with one
  service name keep knocking each other off the broker. The editor warns about any connector file
  that uses a packaged example's service name, and offers `tedge-dot-<file name>`.
- **Upload connector file** adds an existing `.toml` file. The file is checked like the editor
  checks a file and becomes an entry named after it: `line-3.toml` is the type `tedge-dot-line-3`.
  A file with a `[library]` table becomes a point library of its protocol instead. A valid file is
  added with *Add file*, optionally for one device type. A file with problems can be opened in the
  editor to fix it there. Other TOML files are refused.
- **Edit** opens the file in the editor. Saving replaces the entry's file.
- **Duplicate** opens a copy in the editor, not saved yet: the same content, description and
  device type, named "<name> copy" with the file name `<file>-copy`. The copy of a connector file
  gets the service name `tedge-dot-<file>-copy`, because a service name must be unique on a
  gateway; everything else, comments included, stays as it is.
- **Send to a gateway** installs the file on one gateway, declaring it first when the gateway
  does not manage it (see [Declaring a file on a gateway](#declaring-a-file-on-a-gateway)).
- **Send to a group** creates one bulk operation for the devices in a group. A group send never
  declares files: the dialog lists the devices in the group that do not support the file's
  type, because their operations would fail. It checks the devices directly in the group, not
  those in subgroups.
- **Delete** removes the entry and its file from the repository. Gateways keep their copy.

### Form and TOML

The editor shows a file as a **form** or as **TOML**, switched above the editing area. Both edit
the same file.

The form has the sections of the docs site's config builder: `[connector]` with its reporting,
grouping and measurement settings, `[mqtt]`, `[connection]`, and each device with its settings,
`protocol_address` and points. Each field has a help text, and a schema error shows under the
field it concerns.

A device starts with its name, poll interval and point libraries, then its **Protocol address**,
which is always shown. The device's heading repeats where it connects, such as its OPC UA
endpoint or its Modbus host and port. The collapsed **Device settings** hold the type, the default
mode, the requests in flight and, for OPC UA, the address options most devices leave alone: the
password file, the user certificate and key, and the switches for plaintext passwords,
deprecated security and trusting any server certificate. Device settings open by themselves when
one of their fields has an error.

For OPC UA, **Security policy** and **Security mode** are dropdowns in `[connection]` and in each
device's protocol address. *Not set* is the first choice, and the hint under the field says what
then applies: the connection's setting, or the policy's default mode. The deprecated policies
`Basic128Rsa15` and `Basic256` come last and are marked. Choosing the policy `None` sets a mode
of `sign` or `sign_and_encrypt` next to it to `none`. *Add device*, *Add point* and the remove buttons start from the protocol's
templates, and switching the protocol gives every device and point the new protocol's address
fields while keeping policies. Device names and point ids that are still the old protocol's
defaults become the new protocol's: from OPC UA to SNMP, `opc1` becomes `switch1` and
`temperature_2` becomes `uptime_2`. Names you chose stay. Keys the form has no field for stay in
the file and are listed as "Also set, kept as is".

A form edit changes only the lines it concerns, so the file keeps its comments and layout. New
devices and points are added at the end of their device's section in the config builder's
layout. Removing a device or point also removes the comments inside its section. If an edit
cannot be written into the file that way, the editor asks before it rewrites the whole file in the
standard layout, and says how many comment lines that drops. Files open in the form, except files
with a syntax error, which open in TOML with the error marked.

Passwords, tokens and communities a file holds as plain text are hidden on screen: the form shows
them as a password field with a button that shows the value, the TOML view blurs them until you
switch on **Show passwords**. The OT connectors tab does the same in its editor and shows dots in
its Changes and History views. The file itself keeps the value, so everyone who can read the
repository entry or the file on the gateway can read it; a `password_file` on the gateway keeps
it out of the file.

### Saving and sending

**Save** stores the file in the repository only; gateways keep their copy until it is sent.
**Save and send** saves and then opens *Send to a gateway* for the saved entry
([Declaring a file on a gateway](#declaring-a-file-on-a-gateway)). When the editor was opened
from a scan of a gateway, the button sends to that gateway without asking which one; libraries
the connector file needs and the gateway lacks are sent first. To change a gateway's file without
a repository entry, use its [OT connectors tab](#the-ot-connectors-tab).

### What the editor checks

Before saving, the editor validates the file with the same code as the docs site's config
builder: TOML syntax, then the contract schema (`doc/contract/schemas/config.schema.json`) and
each protocol's address shapes. Syntax errors are marked at their line; schema errors are listed
with the key they concern, for example `device "Pump01" › point "flow" › datatype`.

For OPC UA, it also makes the security checks the connector makes before it connects
([OPC UA connector spec §3.3](connectors/opcua-connector-spec.md#33-policy-and-mode)): a policy or mode it does not
know, a deprecated policy without `allow_deprecated_security`, the mode `none` with a secure
policy, and `sign` or `sign_and_encrypt` with the policy `None`. The error shows at the field that
sets the value, which may be in `[connection]` when the device takes its setting from there.

Every name in a device's `points_from` must be a point library that exists for the file's
protocol: one in the repository, or one the tedge-dot packages install (see
[Point libraries](#point-libraries)). A path is refused, because Cumulocity can neither deliver
nor check the file it names. Like a schema error, an unknown reference keeps *Save* disabled.

A method point (`access = "call_method"`) takes no value settings: `datatype`, `poll_interval`,
`subscribe` and the other fields that describe a value are refused with "does not apply to a
call_method point", as the connectors refuse them. For OPC UA, the method address keys
(`object_id`, `method_id`, `inputs`) apply only to a method point, and the variable keys not to
one.

The check cannot see what only the gateway knows, such as whether a file named by a setting can
be read. **A file that tedge-dot refuses still counts as installed in Cumulocity**: the connector
logs the problem and keeps its previous configuration until the next restart, after which it
stays stopped until the file is fixed. Check the connector after sending a file that changes file
paths.

## Point libraries

A point library (contract §3.4) is the point list of one device type, without connection data:
a `[library]` table with the protocol and optionally the device type, and `[[point]]` entries with
the same fields as a device's points. A device lists the libraries it inherits from in
`points_from`; tedge-dot applies them in order, then the device's own points, and a point with an
id that exists patches it.

The second list on the OT connectors page holds the repository's libraries, with the same actions
as connector files: **Add point library**, **Upload point library**, **Edit**, **Duplicate**,
**Send to a gateway**, **Send to a group** and **Delete**. Deleting a library that connector entries
reference names those entries first, because they cannot be saved again while the reference
stays.

In the editor, a library has a library name instead of a file name. Its form shows the protocol,
the `[library]` settings (device type, version, description, and for OPC UA the namespaces) and
the points, with the same point fields as a device. The protocol and the name are fixed once the
library is saved, because its type and its folder on gateways name them.

In a connector file, each device's **Point libraries** field is an ordered list: add a library
from the ones available for the protocol, move it up or down, or remove it. Below it, *From point
libraries* lists the points the device inherits, read-only, with the library each comes from.
*Override* adds a point with the same id to the device, which patches the library's point; the
device's own points that override one are marked. A device without its own type shows the type it
inherits from its first library that declares one.

The tedge-dot packages install a `demo-sim` library for each protocol in
`/usr/share/tedge-dot/points.d`. The plugin knows the libraries of its own tedge-dot version:
connector files can reference them without a repository entry, and they are never sent. A
repository library of the same name takes their place, as on the gateway.

Sending a connector file to a gateway brings the repository libraries it references. The ones the
gateway does not support yet are declared in the same edit as the connector file, with one
confirmation, and sent before it. A library the gateway already supports is not sent again; send
the library itself to update it. tedge-dot re-reads the libraries its connector files reference,
so a new version applies without a restart.

A group send stays one bulk operation and adds no files: its check also lists the devices that
lack a library the file references, and reminds you to send changed libraries to the group
first.

## Points from a namespace scan

Instead of copying node ids from an OPC UA client, build a library or a device's points from a
scan of the server. The third list on the OT connectors page, **Namespaces**, holds the scans
stored in Cumulocity ([namespace files](namespace-files.md)):

- **Scan address space** asks a gateway to scan one of its OPC UA devices, with the device's own
  connection settings, and adds the result to the list. The gateway needs
  [opcua-scan](namespace-files.md#install-opcua-scan). A scope (start node, depth, include and
  exclude patterns, node classes, children per node) keeps large address spaces manageable. A
  device keeps one namespace file: a new scan replaces the previous one once it succeeds.
- **Upload namespace file** stores a file written by
  `opcua-scan browse ... --output tedge-dot-namespace` elsewhere, such as on a laptop. It replaces
  an earlier upload of the same server.
- **Download** saves a file as `.json.gz`, and **Delete** removes it. Libraries made from it stay.

**Create from namespace** opens a file as a tree. Expand it, search by name or path, and filter by
node class, data type, writable nodes, or nodes with points. Check a variable to take its proposed
point, or an object to take the points of the variables below it; a structure proposes one point
per field. Methods are actions, not values: check a method itself to add its `call_method` point,
which Cumulocity can then trigger with a `c8y_CallMethod` operation (an object with nothing but
methods below it takes those). A node marked with a ban sign has no point, and its details say why
(an array, a property, an unsupported type). *truncated* marks a branch the scan did not read in
full.

The checked points are listed on the right. Change a point's id, name or unit in place, or mark
several and set subscribe or poll with an interval, the access, and the measurement type and
fragment at once. Method points take only an id and a name: a change of several points leaves
their other settings alone and says so. Two points with the same id are marked, and the result cannot be created until
one is renamed.

Choose where the points go:

- **New point library**: a name and an optional device type. The library gets the scan's
  namespace table.
- **Existing point library**, or a **device in a connector file**: the points the target already
  has for nodes in the scan start checked. Unchecking one removes it, checking a node adds its
  point, and the target's other points, settings and comments stay. New points are written in the
  target's namespace numbering; a namespace it lacks is appended to its table.

**Open in editor** opens the result unsaved, with a note on what changed. Check it and save it as
any other entry, then send it to the gateway.

When a scan's connector file and device are in the repository, the picker starts with that device
as the target, so a scan made from a gateway lands in the right file without choosing it.

You can also start from the file: in the editor of an OPC UA connector file, each device has
**Add points from namespace** next to *Add point*; an OPC UA library has it too. The picker opens
with the device's scan (one made from the same connector file first, then the newest; choose
another at the top) and the file you are editing as the target, unsaved changes included. If the
device has no scan yet, scan it or upload a file from there. **Open in editor** brings you back
with the points added; **Back to the editor** brings you back unchanged.

## The OT connectors tab

Every device that supports the configuration type `tedge-configuration-plugin` gets an **OT
connectors** tab after Configuration: thin-edge.io gateways, and child devices that run their own
thin-edge.io agent. It shows the gateway's connector files and point libraries next to an editor,
so you can change a file and install it without a repository entry.

The list holds the files the gateway manages, connector files first, then point libraries. Each
shows its status:

- **Written** and a time: the last install succeeded, and the file is the one Cumulocity sent.
- **Read** and a time: the newest snapshot, when no send is newer or the gateway's file differs
  from what was sent.
- **Reading** or **Installing** while a snapshot request or an install runs.
- **Install failed** after a failed send, until the next one.
- **Not on gateway**: the file is declared, but the gateway has no file at its path.
- **Not read**: Cumulocity has no content for the file yet. Selecting it reads it.
- **1 change**, **2 changes** and so on: unsent changes in this browser.

Selecting a file opens it in the pane, in the editor's **Form** and **TOML** views with the
editor's checks. Above them, the pane shows the file's status, path and service, and where its
content came from, such as a repository entry. **Check data** opens the gateway's child devices,
and **Sync from gateway** reads the file again. **Changes** compares your changes with the
gateway's file. **History** lists the file's snapshots: select one to see it, and **Load** it as a
change.

There is no *Get snapshot* step: the tab shows what Cumulocity already has, the file of the last
successful send or the newest snapshot. It asks the gateway for a snapshot only for a selected
file it has no content for, right after an install, and on *Sync from gateway*. Each request is an
operation in your name.

Changes stay in your browser until you install or discard them, also over a reload. They are kept
per tenant, user, gateway and file, and the pane says when the gateway's file changed since your
change started. **Discard** drops a change. The pane's menu adds:

- **Replace with repository entry**: pick one of the repository entries of the file's type, for
  the gateway's device type or for no device type. The list shows the newest first and loads more
  as you scroll; search finds entries by name. The dialog shows how the entry differs from the
  pane's content, and **Replace** makes it a change.
- **Replace with uploaded file**: a `.toml` file from your computer becomes a change.
- **Save to repository**: the file as the pane shows it becomes a new repository entry.
- **Download**: the file as the pane shows it.

### Installing a file

**Install** sends the change in steps that the pane shows, each with its operation and a link to
the gateway's Control tab:

1. **Check**: the editor's checks and the [checks against the gateway](#checks-against-the-gateway).
   A problem stops the install.
2. **Declare**: a file the gateway doesn't manage yet is declared first, with the libraries it
   needs ([Declaring a file on a gateway](#declaring-a-file-on-a-gateway)). *Already declared*
   when it is.
3. **Libraries**: point libraries the connector file references and the gateway lacks are sent
   first.
4. **Send**: one `c8y_DownloadConfigFile` operation. A repository entry you didn't change is sent
   with its own file. Anything else is uploaded first, as a binary of type `tedge-dot-install`.
5. **Read back**: a snapshot of the file, also after a failed send, so the pane shows what the
   gateway has.

Install asks once before it changes anything. It shows the entries a new file adds to the
gateway's list, measurements that a changed connector file renames or removes (they start new
series in Cumulocity), and warnings. A send the gateway hasn't picked up yet shows as pending, not
as failed, and leaving the tab doesn't stop it. A failed send shows the gateway's reason, and the
change stays for **Retry** or **Edit**. A file has one install at a time, and a reload or another
browser shows a running one as Installing.

When a send succeeds or fails, the tab deletes the `tedge-dot-install` binaries of the file's
earlier sends. It keeps the one the last successful send used, which Cumulocity links to as the
gateway's current file, and a failed one after it.

### Adding a file

**Add file** adds a connector file or a point library. Give it a name, and a library its protocol:
the dialog shows the path and refuses a name that isn't valid or that the gateway already
manages. Start from:

- the protocol's **example**;
- a **repository entry** of the kind, for the gateway's device type or for no device type, picked
  from the same list as in **Replace with repository entry**;
- a file you **upload**;
- a file **copied from another gateway**: the newest snapshot of one of its files of the kind.
  Nothing is requested from that gateway.
- a file already **on the gateway**, such as a packaged `modbus.toml`. The file is declared and
  read, not created or sent.

*Create* adds the file to the list as a change, marked **New**, and *Install* declares and sends
it. A new connector file's service name follows its name, `tedge-dot-<name>`, also when a copied
file used `tedge-dot-<its file name>`. A file that is declared but **Not on gateway** has the
same starts, with its name fixed.

### Checks against the gateway

Besides the editor's checks, the tab knows the gateway's other files and software:

- A service name another connector file of the gateway uses is a problem, with a button to use
  `tedge-dot-<name>`: two connectors with one service name keep knocking each other off the
  broker.
- A device name another connector file of the gateway uses is a warning.
- Point libraries count as known when tedge-dot ships them, the repository holds them or the
  gateway manages them. Another name is a warning, as the gateway may have the file anyway.
- tedge-dot before 0.0.13 applies a changed file only after a restart, and thin-edge.io before
  2.1 doesn't create the folder for a protocol's first library. Both are warnings.
- When Cumulocity reports the gateway as unavailable, the pane says since when.

Below the list and the pane, **Namespaces** lists the namespace files this gateway's scans
produced, with **Scan address space** when the gateway supports it ([Points from a namespace
scan](#points-from-a-namespace-scan)). *Add points from namespace* in the pane's editor opens the
picker with the file as the target, unsent changes included; *Open in editor* brings you back to
the tab with the points as a change.

## Declaring a file on a gateway

thin-edge.io's file plugin manages the files listed in
`/etc/tedge/plugins/tedge-configuration-plugin.toml`, and supports that list itself as the type
`tedge-configuration-plugin`. To declare the connector file `<name>` (and the libraries it needs),
the plugin:

1. requests a snapshot of `tedge-configuration-plugin` from the gateway;
2. stops if the list already has `/etc/tedge/plugins/ot/<name>.toml` under another type, or the
   type `tedge-dot-<name>` for another path;
3. shows the entry it will append and waits for your confirmation:

   ```toml
   # Added by the tedge-dot OT connectors plugin for Device Management
   [[files]]
   path = '/etc/tedge/plugins/ot/<name>.toml'
   type = 'tedge-dot-<name>'
   user = 'tedge'
   group = 'tedge'
   mode = 0o644
   ```

   A point library's entry also sets `parent_user = 'tedge'`, `parent_group = 'tedge'` and
   `parent_mode = 0o755`, so the file plugin creates its protocol folder in `points.d` when the
   first library of that protocol arrives (thin-edge.io 2.1). Every file the send needs is in one
   entry list and one confirmation.

4. sends the extended list back, leaving everything else in it unchanged byte for byte, and
   removes the temporary upload once the send succeeded or failed;
5. waits until the gateway supports every new type. Then the tab's install, or a send from the OT
   connectors page or the editor, sends the libraries and the file.

## Moving from a file declared by hand

A connector file already declared with the type `tedge-dot-<name>` shows up on the OT connectors
tab as it is. One declared under another type keeps working in the Configuration tab, but the tab
doesn't list it, and this plugin refuses to declare its path a second time. Rename its type in
`tedge-configuration-plugin.toml` to `tedge-dot-<name>` to manage it here.
