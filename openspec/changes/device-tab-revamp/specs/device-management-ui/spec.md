## MODIFIED Requirements

### Requirement: OT connectors device tab
Devices whose `c8y_SupportedConfigurations` contains `tedge-configuration-plugin` SHALL get an "OT
connectors" tab. Other devices SHALL not get it. The tab SHALL list the files the gateway manages,
its `tedge-dot-` types: connector files, then point libraries, each with its file name, protocol
and status. It SHALL open the selected file in an editor pane beside the list, the way Device
Management's Configuration tab shows a device's file, without a repository half. The tab SHALL
offer Add file and Reload, and SHALL keep the namespaces card below the list and the pane. It SHALL
work on this gateway only: sending a file to several gateways stays on the OT connectors page, and
the tab SHALL offer no action that removes a file from the gateway.

#### Scenario: Device without thin-edge.io
- **WHEN** a device's supported configurations do not contain `tedge-configuration-plugin`
- **THEN** the device has no "OT connectors" tab

#### Scenario: Gateway without connector files
- **WHEN** a thin-edge.io gateway supports no `tedge-dot-` type
- **THEN** the tab shows an empty list with Add file

#### Scenario: Files and pane
- **WHEN** a gateway supports `tedge-dot-opcua-pump` and `tedge-dot-points.modbus.energy-meter`, and a user selects `opcua-pump.toml`
- **THEN** the list shows `opcua-pump.toml` under Connector files and `energy-meter.toml` under Point libraries, and the pane shows `opcua-pump.toml` with the path `/etc/tedge/plugins/ot/opcua-pump.toml`

### Requirement: Registered file missing on the gateway
When the newest `c8y_UploadConfigFile` or `c8y_DownloadConfigFile` operation of a file's type is a
failed snapshot request whose failure reason contains "Config file not found", the tab SHALL show
the file as Not on gateway. When the file is selected, the pane SHALL show its path and offer Add
file's starts, except *On the gateway*, to give it content; Install SHALL then create the file.

#### Scenario: Snapshot of a missing file
- **WHEN** the snapshot request for `tedge-dot-opcua2` failed with `Config file not found: /etc/tedge/plugins/ot/opcua2.toml`
- **THEN** the list shows `opcua2.toml` as Not on gateway, and the pane shows `/etc/tedge/plugins/ot/opcua2.toml` and the starts of Add file

#### Scenario: File sent afterwards
- **WHEN** a file of type `tedge-dot-opcua2` was sent successfully after that failed request
- **THEN** the list shows it as Written

### Requirement: Library references
A device's `points_from` SHALL only name libraries that exist for the file's protocol: repository
libraries and the libraries the tedge-dot packages install. A path or an unknown name SHALL be a
validation problem that prevents saving. The form SHALL offer the available libraries in a
dropdown, keep their order, and show the points a device inherits, read-only and with their
library, resolved with the contract's rules (§3.4). On a gateway's OT connectors tab, the libraries
the gateway manages SHALL also exist, with the points of their newest content, and an unknown name
SHALL be a warning that Install asks to confirm instead of a problem, because a package can
install libraries the plugin doesn't know. A path SHALL stay a problem there.

#### Scenario: Unknown library
- **WHEN** a Modbus device names `points_from = ["acme-meter-v3"]` and no such library exists
- **THEN** the editor names the unknown library at that device and Save stays disabled

#### Scenario: Packaged library
- **WHEN** a Modbus device names `points_from = ["demo-sim"]`
- **THEN** the reference is valid and the form shows the points of the packaged `demo-sim` library

#### Scenario: Override
- **WHEN** a device references `acme-meter` and has its own point with the id of an inherited one
- **THEN** the form shows that point as overriding the library's

#### Scenario: Library managed by the gateway
- **WHEN** a file on the tab of a gateway that manages `tedge-dot-points.modbus.energy-meter` names `points_from = ["energy-meter"]`, which the repository doesn't hold
- **THEN** the reference is valid and the form shows the points of the gateway's `energy-meter.toml`

#### Scenario: Unknown library on the tab
- **WHEN** a file on the tab names `points_from = ["acme-meter-v2"]`, which neither the repository, the packages nor the gateway's managed files hold
- **THEN** the editor warns at that device, and Install asks to confirm before it sends the file

### Requirement: Registering a file on a gateway
To register a connector file `<name>` on a gateway, the UI SHALL request a fresh snapshot of
`tedge-configuration-plugin`, append one `[[files]]` entry with the path
`/etc/tedge/plugins/ot/<name>.toml`, the type `tedge-dot-<name>`, user and group `tedge` and mode
`0o644`, and send the result back. A point library `<protocol>.<name>` SHALL get the path
`/etc/tedge/plugins/ot/points.d/<protocol>/<name>.toml`, the type
`tedge-dot-points.<protocol>.<name>`, and additionally `parent_user` and `parent_group` `tedge` and
`parent_mode` `0o755`. Files registered in one send SHALL be appended in one edit. It SHALL keep the rest of the file unchanged, byte for byte. It
SHALL show the entry for confirmation before sending. It SHALL refuse when the path is already
registered under another type. The UI SHALL delete the temporary binary when the send of the list
succeeded or failed, and SHALL keep it while that send is pending, so that a gateway that picks it
up later still finds it.

#### Scenario: Adding a connector file
- **WHEN** a user adds the entry `tedge-dot-line-3` to a gateway that does not offer that type
- **THEN** the gateway's list gains one entry for `/etc/tedge/plugins/ot/line-3.toml`, the gateway offers `tedge-dot-line-3`, and a `c8y_DownloadConfigFile` operation installs the file

#### Scenario: Path registered under another type
- **WHEN** the gateway's list already has `/etc/tedge/plugins/ot/line-3.toml` with the type `line3`
- **THEN** the UI refuses to register it, names the existing type, and sends nothing

#### Scenario: File already on the gateway
- **WHEN** a user registers `modbus` on a gateway with the packaged `modbus.toml`
- **THEN** the gateway offers `tedge-dot-modbus`, and its snapshot holds the packaged file

#### Scenario: Gateway not picking up the list
- **WHEN** the gateway doesn't pick up the send of the list while the UI waits
- **THEN** the temporary binary stays, and the gateway can still download it when it connects

### Requirement: Creating a file for a gateway
When the editor page is opened for a gateway, with the gateway's id in its URL as a namespace scan
of that gateway opens it, it SHALL know that gateway. Save SHALL then open the send dialog for the
saved entry and that gateway, which registers the file if needed and sends it, and the editor SHALL
return to the gateway's OT connectors tab when the dialog closes. Cancel SHALL return to that tab.
When the URL names a file, the editor SHALL fix the file name, and for a library its protocol, to
that file's. The editor SHALL ignore a gateway id, file name or protocol that is not valid. It
SHALL not prefill the device type.

#### Scenario: New file for a gateway
- **WHEN** the editor is opened for `gw-1`, and a user saves the connector file `line-4` and sends it in the dialog that opens
- **THEN** the repository holds an entry of type `tedge-dot-line-4`, `gw-1` gets a `c8y_DownloadConfigFile` operation for it, and the user is on the tab of `gw-1`

#### Scenario: Cancel for a gateway
- **WHEN** a user opens the editor for `gw-1` and chooses Cancel
- **THEN** the user is on the tab of `gw-1` and nothing is saved

## ADDED Requirements

### Requirement: Status of a file on the gateway
The tab SHALL show, for each file, where its content comes from and when: Written with the time of
the last successful send, from the gateway's `c8y_Configuration_<type>`, or Read with the time of
the newest snapshot, when no send is newer or a snapshot taken after the send holds other content.
It SHALL show Reading while a snapshot request runs, Installing while an install runs, Install
failed after a failed send until the next one, the number of unsent changes, and Not on gateway as
"Registered file missing on the gateway" describes. The pane SHALL show the content the status
names, with the file's path and service. The tab SHALL request a snapshot of a file only when the
file is selected and the tab has no content for it, right after each install, and on Sync from
gateway. It SHALL update the statuses when the gateway's operations change, and SHALL show an
install that ran or still runs while the tab was closed when it opens again.

#### Scenario: Last install
- **WHEN** `opcua-pump.toml` was sent successfully at 10:33 and read back right after
- **THEN** the list shows Written 10:33, and the pane shows the file that was sent

#### Scenario: File only read
- **WHEN** `modbus-press.toml` has no send record and a snapshot from 09:12
- **THEN** the list shows Read 09:12, and the tab requests no snapshot

#### Scenario: File without content
- **WHEN** a user selects `snmp-switches.toml`, which has neither a send record nor a snapshot
- **THEN** the tab requests one snapshot and shows Reading until it arrives

#### Scenario: Changed on the gateway
- **WHEN** a snapshot that Sync from gateway took after the last send holds other content
- **THEN** the list shows Read with that snapshot's time, and the pane shows the snapshot

### Requirement: Editing a file on the tab
The pane SHALL show the selected file in the editor's form and TOML views, with the editor's checks
(see "Validation before saving") and the file name fixed. A change SHALL stay unsent until Install,
SHALL be marked in the list and the pane, and SHALL survive a reload in the same browser until it
is installed or discarded; Discard SHALL drop it. When the gateway's content is no longer the one a
change started from, the pane SHALL say so. A Changes view SHALL show the change against the
gateway's content. The pane's menu SHALL offer Replace with repository entry, Replace with uploaded
file, Save to repository for users who can add repository entries, and Download. Replace with
repository entry SHALL open a dialog that lists the repository entries of the file's type for the
gateway's device type or none, newest first, with a search by name, loading more as the list
scrolls so that any number of entries works, and that shows how a picked entry differs from the
pane's content before Replace loads it. Loaded content SHALL be a change like any other. The pane
SHALL name where the content came from: the entry or uploaded file
a change was loaded from, or else the repository entry whose binary the gateway's
`c8y_Configuration_<type>` links to. Points added from a namespace scan SHALL return to the tab as
a change to the file.

#### Scenario: Change kept over a reload
- **WHEN** a user changes Pump01's measurement `flow` to `flowRate` in the form and reloads the page
- **THEN** the list shows 1 change for `opcua-pump.toml`, and the form still holds `flowRate`

#### Scenario: Changes view
- **WHEN** the Changes view is open for that change
- **THEN** it shows the line with `flow` as removed and the line with `flowRate` as added

#### Scenario: Replace with repository entry
- **WHEN** a user chooses Replace with repository entry and picks the entry "Press controller, hall 2"
- **THEN** the dialog shows how the entry differs from the pane's content, Replace puts it in the editor as an unsent change, and the gateway gets no operation

#### Scenario: Many repository entries
- **WHEN** the repository holds 100 entries of `tedge-dot-modbus-press` and a user types "hall 2" in the dialog's search
- **THEN** the dialog lists only the entries whose name contains "hall 2", newest first

#### Scenario: Replace with uploaded file after an entry
- **WHEN** a user replaces the file with the entry "Press controller, hall 2", then chooses Replace with uploaded file and picks `press.toml`
- **THEN** the editor holds `press.toml`'s content as an unsent change, the pane says "From uploaded file press.toml", and Install uploads the file

#### Scenario: Source of the file
- **WHEN** `c8y_Configuration_tedge-dot-modbus-press` links to the binary of the entry "Press controller, hall 2"
- **THEN** the pane says "From entry Press controller, hall 2"

### Requirement: History of a file
The History view SHALL list the file's snapshots on this gateway, newest first, with their times,
SHALL show each one, and SHALL load one into the editor as an unsent change, to be installed like
any other.

#### Scenario: Back to an earlier version
- **WHEN** a user opens History for `opcua-pump.toml` and loads the snapshot of 3 Dec
- **THEN** the editor holds that content as a change, and Install puts it on the gateway

### Requirement: Adding a file on the tab
Add file SHALL ask for the kind, connector file or point library, the name, the protocol, and where
to start: *<Protocol> example*, *Repository entry* (entries of that kind, for the gateway's device
type or none, listed and searched as in Replace with repository entry), *Upload a file*, *Copy from
another gateway*, or *On the gateway*. It SHALL show the path the name gives, SHALL refuse a name
that is not valid, and SHALL refuse a name the gateway already manages, naming that file. Create
SHALL add the file to the list and open it in the pane as an unsent change, with nothing changed on
the gateway until Install, and SHALL say that Install declares the file first. *Copy from another
gateway* SHALL offer the files of that kind that another thin-edge.io gateway has a snapshot of, and
SHALL request nothing from that gateway. *On the gateway* SHALL instead declare the file, after the
confirmation "Registering a file on a gateway" describes, and request a snapshot of it, sending
nothing else. A new connector file's service name SHALL follow its name, as "Service name of a new
connector file" describes, also when it starts as `tedge-dot-<file name>` of the file it was copied
from.

#### Scenario: New file from the example
- **WHEN** a user adds the connector file `line2-press` with the protocol Modbus, starting from the Modbus example
- **THEN** the list shows `line2-press.toml` with 1 change, the pane holds the example with the service name `tedge-dot-line2-press`, and the gateway gets no operation

#### Scenario: File already on the gateway
- **WHEN** a user adds `modbus` *On the gateway* on a gateway that has the packaged `modbus.toml` but doesn't manage it
- **THEN** after the confirmation the gateway supports `tedge-dot-modbus`, and the pane shows the packaged file as read from the gateway

#### Scenario: Copy from another gateway
- **WHEN** a user adds `opcua-pump` as a copy of `line1-gateway`'s `opcua-pump.toml`, whose newest snapshot is from 3 Dec
- **THEN** the pane holds that snapshot's content, and `line1-gateway` gets no operation

#### Scenario: Name already managed
- **WHEN** a user enters the name `opcua-pump` on a gateway that supports `tedge-dot-opcua-pump`
- **THEN** Add file refuses it and names `opcua-pump.toml`

### Requirement: Installing a file
Install SHALL put the pane's content on the gateway in steps, each shown with its state and its
operation:
- check the content with the editor's checks and "Checks against the gateway"; a problem stops the
  install;
- declare the file when the gateway doesn't support its type, as "Registering a file on a gateway"
  describes, together with the repository libraries the file references and the gateway doesn't
  support, which are then installed first, as "Sending with libraries" describes;
- ask once to confirm, naming them, when the change renames or removes measurements;
- send the file as a `c8y_DownloadConfigFile` operation, with the binary of a repository entry when
  the content is that entry's unchanged, otherwise with an upload of the content, and follow the
  operation through PENDING, EXECUTING, and SUCCESSFUL or FAILED with the gateway's failure reason;
- request a snapshot of the file right after the send.

The send's status SHALL be the install's result. After SUCCESSFUL the status SHALL be Written, with
a link to check the data on the gateway's devices, and the change SHALL be done. After FAILED the
status SHALL be Install failed, the step SHALL show the failure reason as the operation reports it,
and the change SHALL stay for Retry or Edit. A file SHALL have one install at a time. An operation
the gateway hasn't picked up SHALL show as pending, not as failed, and leaving the tab SHALL not
stop it. When Cumulocity reports the gateway as unavailable, the pane SHALL say since when.

#### Scenario: Changed measurement
- **WHEN** a user installs the change of Pump01's `flow` to `flowRate` in `opcua-pump.toml`
- **THEN** Install asks to confirm the renamed measurement, the gateway gets one `c8y_DownloadConfigFile` operation of type `tedge-dot-opcua-pump`, and after SUCCESSFUL and the read-back the list shows Written with the send's time

#### Scenario: New file
- **WHEN** a user installs the new connector file `line2-press`
- **THEN** Install shows its `[[files]]` entry for confirmation, the gateway supports `tedge-dot-line2-press`, and then gets the file

#### Scenario: Failed send
- **WHEN** the send fails with `No space left on device (os error 28)`
- **THEN** the step shows that reason, the list shows Install failed, the read-back shows the gateway's previous file, and the change stays in the editor

#### Scenario: Unchanged repository entry
- **WHEN** a user replaces the file with the entry "Press controller, hall 2" and installs it unchanged
- **THEN** the operation links to the entry's binary, and nothing is uploaded

#### Scenario: Gateway not reachable
- **WHEN** the gateway doesn't pick up the send while the tab waits
- **THEN** the step stays PENDING, and after a reload the list still shows Installing

### Requirement: Uploads of installed files
An upload for an install SHALL be a binary of type `tedge-dot-install`. When a send is SUCCESSFUL or
FAILED, the tab SHALL delete the `tedge-dot-install` binaries that the gateway's earlier sends of
that type used, except the last successful send's and a failed send after it. It SHALL delete
nothing when it only stops waiting, and SHALL never delete a binary of another type.

#### Scenario: Second successful install
- **WHEN** `opcua-pump.toml` was installed with upload A and is then installed successfully with upload B
- **THEN** A is deleted, B is kept, and `c8y_Configuration_tedge-dot-opcua-pump` links to B

#### Scenario: Failed install
- **WHEN**, after A was installed successfully, an install with upload B fails
- **THEN** A and B are kept, and a later successful install with upload C deletes both

#### Scenario: Repository entry's binary
- **WHEN** an earlier send of the type used a repository entry's binary
- **THEN** that binary stays

### Requirement: Checks against the gateway
Before Install, the tab SHALL compare a connector file with the gateway's other connector files,
from their newest content in Cumulocity. A service name another one uses SHALL stop the install,
and the tab SHALL offer `tedge-dot-<file name>`. A device name another one uses SHALL be a warning.
The pane SHALL warn when the gateway's software list shows tedge-dot older than 0.0.13, which
applies a changed file only after a restart, and when Install would declare the first point library
of a protocol on a gateway whose thin-edge.io is older than 2.1, which doesn't create the library's
folder.

#### Scenario: Service name in use
- **WHEN** `line2-press.toml` has the service name `tedge-dot-modbus-press`, which the gateway's `modbus-press.toml` uses
- **THEN** Install stops, names `modbus-press.toml`, and offers `tedge-dot-line2-press`

#### Scenario: Old tedge-dot
- **WHEN** the gateway's software list shows tedge-dot 0.0.12
- **THEN** the pane warns that a changed file applies only after a restart
