import {
  entryPickerQuery,
  gatewaysQuery,
  groupsQuery,
  libraryEntriesQuery,
  managedEntriesQuery,
  namespaceFilesQuery,
  queryValue,
  scanGatewaysQuery,
} from './queries';

describe('queries', () => {
  it('lists the entries of one type for a picker, newest first', () => {
    expect(entryPickerQuery({ type: 'tedge-dot-opcua-pump', deviceType: 'thin-edge.io' })).toBe(
      "$filter=(type eq 'c8y_ConfigurationDump' and configurationType eq 'tedge-dot-opcua-pump'" +
        " and (not(has(deviceType)) or deviceType eq 'thin-edge.io')) $orderby=lastUpdated desc"
    );
  });

  it('lists entries of any device type for a gateway without one, as Device Management does', () => {
    expect(entryPickerQuery({ type: 'tedge-dot-opcua-pump' })).toBe(
      "$filter=(type eq 'c8y_ConfigurationDump' and configurationType eq 'tedge-dot-opcua-pump') $orderby=lastUpdated desc"
    );
  });

  it('lists connector files without point libraries, and a protocol\'s libraries', () => {
    expect(entryPickerQuery({ kind: 'connector', deviceType: 'thin-edge.io' })).toBe(
      "$filter=(type eq 'c8y_ConfigurationDump' and configurationType eq 'tedge-dot-*'" +
        " and not(configurationType eq 'tedge-dot-points.*')" +
        " and (not(has(deviceType)) or deviceType eq 'thin-edge.io')) $orderby=lastUpdated desc"
    );
    expect(entryPickerQuery({ kind: 'library', protocol: 'modbus', deviceType: 'thin-edge.io' })).toBe(
      "$filter=(type eq 'c8y_ConfigurationDump' and configurationType eq 'tedge-dot-points.modbus.*'" +
        " and (not(has(deviceType)) or deviceType eq 'thin-edge.io')) $orderby=lastUpdated desc"
    );
  });

  it('searches the picker by name, with the term kept inside its quotes', () => {
    expect(entryPickerQuery({ type: 'tedge-dot-line-3', deviceType: 'thin-edge.io' }, " hall' 2 ")).toBe(
      "$filter=(type eq 'c8y_ConfigurationDump' and configurationType eq 'tedge-dot-line-3'" +
        " and (not(has(deviceType)) or deviceType eq 'thin-edge.io') and name eq '*hall 2*') $orderby=lastUpdated desc"
    );
  });

  it('keeps a search term inside its quotes', () => {
    expect(queryValue("a' or name eq '*")).toBe('a or name eq *');
    expect(queryValue('a\\')).toBe('a');
  });

  it('lists repository entries by type prefix', () => {
    expect(managedEntriesQuery()).toBe(
      "$filter=(type eq 'c8y_ConfigurationDump' and configurationType eq 'tedge-dot-*') $orderby=name"
    );
    expect(libraryEntriesQuery()).toBe(
      "$filter=(type eq 'c8y_ConfigurationDump' and configurationType eq 'tedge-dot-points.*') $orderby=name"
    );
  });

  it('finds thin-edge.io gateways and groups by name', () => {
    expect(gatewaysQuery(' pump ')).toBe(
      "$filter=(has(c8y_IsDevice) and c8y_SupportedConfigurations eq 'tedge-configuration-plugin' and name eq '*pump*') $orderby=name"
    );
    expect(gatewaysQuery('')).toBe(
      "$filter=(has(c8y_IsDevice) and c8y_SupportedConfigurations eq 'tedge-configuration-plugin') $orderby=name"
    );
    expect(groupsQuery('line')).toBe("$filter=(has(c8y_IsDeviceGroup) and name eq '*line*') $orderby=name");
  });

  it('lists namespace files and the gateways that can scan', () => {
    expect(namespaceFilesQuery()).toBe("$filter=(type eq 'tedge-dot-namespace') $orderby=lastUpdated desc");
    expect(scanGatewaysQuery(" gw' ")).toBe(
      "$filter=(has(c8y_IsDevice) and c8y_SupportedOperations eq 'c8y_ScanAddressSpace' and name eq '*gw*') $orderby=name"
    );
  });
});
