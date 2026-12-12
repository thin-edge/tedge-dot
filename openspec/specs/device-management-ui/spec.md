# device-management-ui Specification

## Purpose

Defines the Device Management plugin that keeps connector files in the configuration repository,
checks and edits them in one place, registers them on gateways and installs them, without changes
on the gateways.

## Requirements

### Requirement: OT connectors page
The plugin SHALL add "OT connectors" to the Management menu, after "Configuration repository". The
page SHALL list, as connector files, the configuration repository entries whose configuration type
starts with `tedge-dot-` but not with `tedge-dot-points.`, and no other entries. Each row SHALL
show the entry's name, description, file name (the type without the prefix), device type and last
update.

#### Scenario: Mixed repository
- **WHEN** the repository holds entries of the types `tedge-dot-opcua-pump`, `tedge.toml` and `mosquitto.conf`
- **THEN** the page lists only the `tedge-dot-opcua-pump` entry

### Requirement: Create and edit entries
Users SHALL be able to add an entry with a name, a description, a file name, an optional device
type and content, and to edit an entry's content in a code editor with TOML highlighting or in a
form. The file
name SHALL match `[A-Za-z0-9][A-Za-z0-9._-]*` and SHALL NOT start with `points.`, which point
libraries use. A saved entry SHALL have the configuration type `tedge-dot-<file name>` and point to
an uploaded binary with the content.

#### Scenario: New entry
- **WHEN** a user adds the file name `line-3` with valid content
- **THEN** the repository holds an entry of type `tedge-dot-line-3` whose binary is that content

#### Scenario: Invalid file name
- **WHEN** a user enters the file name `../tedge`
- **THEN** the form refuses it and nothing is saved

### Requirement: Form view
The editor SHALL offer a form view and a TOML view of the same content. The form SHALL cover the
sections of the docs site's config builder: `[connector]` with `report`, `measurement` and
`grouping`, `[mqtt]`, `[connection]`, and each `[[device]]` with its settings, `protocol_address`
and points, with the builder's help text for each field. It SHALL show a schema error at the field
it concerns, add and remove devices and points, and switch the protocol. Keys the form does not
show SHALL be kept. A form edit SHALL change only the text it concerns, keeping the file's comments
and layout. When an edit cannot be written that way, the editor SHALL ask before it rewrites the
whole file in the config builder's layout. Files SHALL open in the form unless the form cannot
read them.

#### Scenario: Editing a field
- **WHEN** a user changes a Modbus device's `port` to `5020` in the form
- **THEN** the TOML view holds `port = 5020` in that device's `protocol_address`

#### Scenario: Error at its field
- **WHEN** a point's `datatype` is `"float33"`
- **THEN** the form shows the schema's message under that point's datatype field

#### Scenario: File with comments
- **WHEN** a user changes a point's `unit` in the form on `opcua-pump.toml`, which has comment lines
- **THEN** only that point's `unit` line changes in the TOML, and every comment line is still there

#### Scenario: New point in a commented file
- **WHEN** a user adds a point to the device of a commented file in the form
- **THEN** the TOML holds a new `[[device.point]]` table at the end of that device's section, and
  every comment line is still there

#### Scenario: Unknown key
- **WHEN** a point has a `meta` table the form has no field for, and the user changes its `unit`
- **THEN** the written file still holds the `meta` table

#### Scenario: Syntax error
- **WHEN** the content has an unclosed string on line 12
- **THEN** the form view shows no form and names line 12

### Requirement: Upload a connector file
The OT connectors page SHALL add an existing `.toml` file to the repository, one file per upload.
The file SHALL be checked like the editor checks a file before saving, and SHALL become an entry
whose file name is the uploaded name without `.toml`. A valid file SHALL be added with an optional
device type. A file with a syntax or schema problem, or a file name the connector directory cannot
hold, SHALL NOT be added, and SHALL be openable in the editor as a new entry. A point library SHALL
be checked as a library and added as a library entry. Another TOML file without `[connector]` or
`[library]` SHALL be refused with its reason.

#### Scenario: Valid file
- **WHEN** a user uploads `line-3.toml`, a valid connector file
- **THEN** the repository holds an entry of type `tedge-dot-line-3` whose binary is that file

#### Scenario: File with a problem
- **WHEN** a user uploads `pump.toml` with `log_level = "loud"`
- **THEN** the dialog names the problem, does not add the file, and offers to open it in the editor

#### Scenario: Point library
- **WHEN** a user uploads `acme-meter.toml`, a valid Modbus point library
- **THEN** the repository holds a library entry of type `tedge-dot-points.modbus.acme-meter`

### Requirement: Point libraries
The OT connectors page SHALL list, as point libraries in a second list, the repository entries
whose configuration type starts with `tedge-dot-points.`, with their name, description, protocol,
library name and last update, and SHALL offer the same actions as for connector files. A library
entry SHALL have the type `tedge-dot-points.<protocol>.<name>`, where `<protocol>` is its
`[library] protocol` and `<name>` follows the file name rule. The editor SHALL validate a library
with the contract's point-library schema, and its form SHALL show the `[library]` settings and the
points. Deleting a library that connector entries reference SHALL name those entries before it
asks for confirmation.

#### Scenario: Library list
- **WHEN** the repository holds `tedge-dot-line-3` and `tedge-dot-points.modbus.acme-meter`
- **THEN** the page lists `tedge-dot-line-3` under Connector files and `acme-meter` (Modbus) under Point libraries

#### Scenario: New library
- **WHEN** a user adds the Modbus library `acme-meter` with one valid point
- **THEN** the repository holds an entry of type `tedge-dot-points.modbus.acme-meter` with that file

### Requirement: Library references
A device's `points_from` SHALL only name libraries that exist for the file's protocol: repository
libraries and the libraries the tedge-dot packages install. A path or an unknown name SHALL be a
validation problem that prevents saving. The form SHALL offer the available libraries in a
dropdown, keep their order, and show the points a device inherits, read-only and with their
library, resolved with the contract's rules (§3.4).

#### Scenario: Unknown library
- **WHEN** a Modbus device names `points_from = ["acme-meter-v3"]` and no such library exists
- **THEN** the editor names the unknown library at that device and Save stays disabled

#### Scenario: Packaged library
- **WHEN** a Modbus device names `points_from = ["demo-sim"]`
- **THEN** the reference is valid and the form shows the points of the packaged `demo-sim` library

#### Scenario: Override
- **WHEN** a device references `acme-meter` and has its own point with the id of an inherited one
- **THEN** the form shows that point as overriding the library's

### Requirement: Sending with libraries
Sending a connector file to a gateway SHALL first add the repository libraries its devices
reference and the gateway does not offer: register them together with the file in one confirmed
edit, send them, and send the connector file only after they succeeded. Libraries the gateway
already offers SHALL not be sent again.

#### Scenario: Missing library
- **WHEN** a user sends `line-3`, whose device references `acme-meter`, to a gateway that offers neither
- **THEN** one confirmation shows both `[[files]]` blocks, the gateway offers both types, `acme-meter` is installed first and then `line-3`

### Requirement: Validation before saving
Before saving, the editor SHALL validate the content with the docs site's config builder
validation and the contract schema. It SHALL mark syntax errors at their line and column, and list
schema errors with the key they concern. Content with errors SHALL not be saved. The UI and the
config builder SHALL give the same verdict for the same content.

#### Scenario: Syntax error
- **WHEN** a user saves content with an unclosed string on line 12
- **THEN** the editor marks line 12 and nothing is uploaded

#### Scenario: Schema error
- **WHEN** the fourth point of the first device declares `datatype = "float33"`
- **THEN** the editor lists the schema's message for that point's `datatype`, and nothing is uploaded

### Requirement: Duplicate entries
Users SHALL be able to duplicate a connector file or point library entry. The copy SHALL open in
the editor as a new entry that is not saved yet, with the original's content, description and
device type, the name `<name> copy` and the file name `<file name>-copy` (with a number when that
is taken). The copy of a connector file SHALL get the service name `tedge-dot-<file name>-copy`,
written into the text without changing anything else in it.

#### Scenario: Duplicating a connector file
- **WHEN** a user duplicates the entry of `line-3.toml`, whose service name is `tedge-dot-line-3`
- **THEN** the editor opens a new entry with the file name `line-3-copy` and the service name
  `tedge-dot-line-3-copy`, and the repository is unchanged until the user saves

### Requirement: Delete entries
Deleting an entry SHALL ask for confirmation, then remove the entry and its binary.

#### Scenario: Confirmed delete
- **WHEN** a user confirms deleting an entry
- **THEN** the entry and its binary are gone from the repository

### Requirement: Send to a gateway or a group
Users SHALL be able to send an entry to one gateway, as a `c8y_DownloadConfigFile` operation with
the entry's type and binary URL, after registering the file if the gateway lacks the type. They
SHALL also be able to send it to a group, as a bulk operation with the same operation. Before a
group send, the UI SHALL list the gateways in the group that do not offer the type, or a repository
library the connector file references. A group send SHALL never register files.

#### Scenario: Send to a group
- **WHEN** a user sends an entry to a group of 12 gateways, 3 of which do not offer its type
- **THEN** the UI names those 3 gateways before sending, and one bulk operation is created for the group

### Requirement: Registering a file on a gateway
To register a connector file `<name>` on a gateway, the UI SHALL request a fresh snapshot of
`tedge-configuration-plugin`, append one `[[files]]` entry with the path
`/etc/tedge/plugins/ot/<name>.toml`, the type `tedge-dot-<name>`, user and group `tedge` and mode
`0o644`, and send the result back. A point library `<protocol>.<name>` SHALL get the path
`/etc/tedge/plugins/ot/points.d/<protocol>/<name>.toml`, the type
`tedge-dot-points.<protocol>.<name>`, and additionally `parent_user` and `parent_group` `tedge` and
`parent_mode` `0o755`. Files registered in one send SHALL be appended in one edit. It SHALL keep the rest of the file unchanged, byte for byte. It
SHALL show the entry for confirmation before sending. It SHALL refuse when the path is already
registered under another type. When the gateway offers the new type, the UI SHALL delete the
temporary binary.

#### Scenario: Adding a connector file
- **WHEN** a user adds the entry `tedge-dot-line-3` to a gateway that does not offer that type
- **THEN** the gateway's list gains one entry for `/etc/tedge/plugins/ot/line-3.toml`, the gateway offers `tedge-dot-line-3`, and a `c8y_DownloadConfigFile` operation installs the file

#### Scenario: Path registered under another type
- **WHEN** the gateway's list already has `/etc/tedge/plugins/ot/line-3.toml` with the type `line3`
- **THEN** the UI refuses to register it, names the existing type, and sends nothing

#### Scenario: File already on the gateway
- **WHEN** a user registers `modbus` on a gateway with the packaged `modbus.toml`
- **THEN** the gateway offers `tedge-dot-modbus`, and its snapshot holds the packaged file

### Requirement: OT connectors device tab
Devices whose `c8y_SupportedConfigurations` contains `tedge-configuration-plugin` SHALL get an "OT
connectors" tab. Other devices SHALL not get it. The tab SHALL list the device's `tedge-dot-` types,
connector files and point libraries, with Device Management's configuration components. For the selected file, it SHALL request a
snapshot, show the latest snapshot with its time, save it to the repository, download it, and send
it from a repository entry. The tab SHALL open an entry on the OT connectors page from the preview.

The tab SHALL offer one "Add connector file" action, which starts with a choice:
- *From the repository* SHALL send an entry the device does not offer, as "Send to a gateway or a
  group" describes.
- *New file* SHALL open the editor for a new connector file or point library for this device (see
  "Creating a file for a gateway"). It SHALL be hidden from users who can't add repository entries.
- *Already on the gateway* SHALL register a connector file `<name>` or a point library
  `<protocol>.<name>`, show the path it registers, and state that registering neither creates nor
  sends the file. It SHALL send nothing else.

When the selected type has no repository entry, the tab SHALL offer "Create connector file", or
"Create point library" for a library type, to users who can add repository entries.

#### Scenario: Device without thin-edge.io
- **WHEN** a device's supported configurations do not contain `tedge-configuration-plugin`
- **THEN** the device has no "OT connectors" tab

#### Scenario: Gateway without connector files
- **WHEN** a thin-edge.io gateway offers no `tedge-dot-` type
- **THEN** the tab shows an empty list and "Add connector file"

#### Scenario: Snapshot to repository
- **WHEN** a user requests a snapshot of `tedge-dot-opcua-pump` and saves it to the repository
- **THEN** a new entry of type `tedge-dot-opcua-pump` holds the snapshot's content

#### Scenario: Register a point library already on the gateway
- **WHEN** a user chooses *Already on the gateway*, *Point library*, the protocol `opcua` and the name `opcua-demo-pump`
- **THEN** the dialog shows `points.d/opcua/opcua-demo-pump.toml`, and after registering the gateway offers `tedge-dot-points.opcua.opcua-demo-pump`

#### Scenario: Create for a registered type without an entry
- **WHEN** a user selects `tedge-dot-opcua2`, which has no repository entry, and chooses "Create connector file"
- **THEN** the editor opens a new connector file with the file name `opcua2`, which can't be changed

### Requirement: Creating a file for a gateway
When the editor is opened from a gateway's OT connectors tab, it SHALL know that gateway. Save SHALL
then open the send dialog for the saved entry and that gateway, which registers the file if needed
and sends it, and the editor SHALL return to the tab when the dialog closes. Cancel SHALL return to
the tab. When the tab names a type, the editor SHALL fix the file name, and for a library its
protocol, to that type's. The editor SHALL ignore a gateway id, file name or protocol that is not
valid. It SHALL not prefill the device type.

#### Scenario: New file from the tab
- **WHEN** a user chooses *New file* on the tab of `gw-1`, saves the connector file `line-4`, and sends it in the dialog that opens
- **THEN** the repository holds an entry of type `tedge-dot-line-4`, `gw-1` gets a `c8y_DownloadConfigFile` operation for it, and the user is back on the tab of `gw-1`

#### Scenario: Cancel from the tab
- **WHEN** a user opens the editor from the tab of `gw-1` and chooses Cancel
- **THEN** the user is back on the tab of `gw-1` and nothing is saved

### Requirement: Service name of a new connector file
In a new connector file, the editor SHALL set `[connector] service_name` to
`tedge-dot-<file name>` whenever the file name changes, a template is applied, or the protocol is
switched, as long as the current service name is missing, a template's `tedge-dot-<protocol>`, or
the one the editor set last. It SHALL keep a service name the user set, the service name of an
uploaded file, and that of an existing entry. It SHALL keep the rest of the file's text.

#### Scenario: New file from a template
- **WHEN** a user starts a new connector file from the `opcua` template and enters the file name `opcua2`
- **THEN** the service name is `tedge-dot-opcua2`, not the packaged example's `tedge-dot-opcua`

#### Scenario: The user's own service name
- **WHEN** a user sets the service name `line-4-pumps` and then changes the file name to `line-5`
- **THEN** the service name stays `line-4-pumps`

### Requirement: Warning for a packaged service name
The editor SHALL warn when a connector file's service name is that of an example connector file
the tedge-dot packages install in `/etc/tedge/plugins/ot`, unless the file has the example's file
name. The warning SHALL name the example file, SHALL offer to set `tedge-dot-<file name>`, and SHALL
not block saving.

#### Scenario: Example's service name in another file
- **WHEN** the connector file `line-4` has the service name `tedge-dot-opcua`
- **THEN** the editor warns that the packaged `opcua.toml` uses that name, and offers `tedge-dot-line-4`

#### Scenario: A file that replaces the example
- **WHEN** the connector file `opcua` has the service name `tedge-dot-opcua`
- **THEN** the editor shows no warning

### Requirement: Registered file missing on the gateway
When the newest `c8y_UploadConfigFile` or `c8y_DownloadConfigFile` operation of the selected type
is a failed snapshot request whose failure reason contains "Config file not found", the tab SHALL say
that the file is registered but missing on the gateway, with its path, and SHALL offer to create it
(when the type has no repository entry and the user can add entries) or to send an entry.

#### Scenario: Snapshot of a missing file
- **WHEN** the snapshot request for `tedge-dot-opcua2` failed with `Config file not found: /etc/tedge/plugins/ot/opcua2.toml`
- **THEN** the tab says that `/etc/tedge/plugins/ot/opcua2.toml` is registered but missing on the gateway

#### Scenario: File sent afterwards
- **WHEN** an entry of type `tedge-dot-opcua2` was sent successfully after that failed request
- **THEN** the tab shows no hint
