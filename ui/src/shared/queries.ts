/**
 * Inventory queries the plugin sends. Plain strings in the platform's query language, built here
 * so they are tested without a tenant.
 */
import { NAMESPACE_TYPE, SCAN_OPERATION } from './namespace-file';
import { LIBRARY_PREFIX, REGISTRATION_TYPE, TYPE_PREFIX } from './naming';

/** A search term as a quoted query value: quotes and backslashes cannot end the string early. */
export function queryValue(term: string): string {
  return term.replace(/[\\']/g, '');
}

/** Repository entries of connector files and point libraries, by name; `entriesOfKind` tells them apart. */
export function managedEntriesQuery(): string {
  return `$filter=(type eq 'c8y_ConfigurationDump' and configurationType eq '${TYPE_PREFIX}*') $orderby=name`;
}

/** The repository entries a picker lists: those of one type, or of a kind (a library's of one protocol). */
export type EntryScope = { deviceType?: string } & ({ type: string } | { kind: 'connector' } | { kind: 'library'; protocol: string });

/**
 * Repository entries to pick from, newest first: of the scope, for the gateway's device type or for
 * none, and whose name contains `term`. Like Device Management, a gateway without a type gets all.
 */
export function entryPickerQuery(scope: EntryScope, term = ''): string {
  const parts = ["type eq 'c8y_ConfigurationDump'"];
  if ('type' in scope) {
    parts.push(`configurationType eq '${queryValue(scope.type)}'`);
  } else if (scope.kind === 'library') {
    parts.push(`configurationType eq '${LIBRARY_PREFIX}${queryValue(scope.protocol)}.*'`);
  } else {
    parts.push(`configurationType eq '${TYPE_PREFIX}*'`, `not(configurationType eq '${LIBRARY_PREFIX}*')`);
  }
  const deviceType = queryValue(scope.deviceType ?? '');
  if (deviceType) {
    parts.push(`(not(has(deviceType)) or deviceType eq '${deviceType}')`);
  }
  const name = queryValue(term.trim());
  if (name) {
    parts.push(`name eq '*${name}*'`);
  }
  return `$filter=(${parts.join(' and ')}) $orderby=lastUpdated desc`;
}

/** Repository entries of point libraries, by name. */
export function libraryEntriesQuery(): string {
  return `$filter=(type eq 'c8y_ConfigurationDump' and configurationType eq '${LIBRARY_PREFIX}*') $orderby=name`;
}

/** thin-edge.io gateways whose name contains `term`. */
export function gatewaysQuery(term: string): string {
  const name = queryValue(term.trim());
  const byName = name ? ` and name eq '*${name}*'` : '';
  return `$filter=(has(c8y_IsDevice) and c8y_SupportedConfigurations eq '${REGISTRATION_TYPE}'${byName}) $orderby=name`;
}

/** Groups whose name contains `term`. */
export function groupsQuery(term: string): string {
  const name = queryValue(term.trim());
  const byName = name ? ` and name eq '*${name}*'` : '';
  return `$filter=(has(c8y_IsDeviceGroup)${byName}) $orderby=name`;
}

/** Namespace files (binaries of type `tedge-dot-namespace`), newest first. Binaries have no creationTime. */
export function namespaceFilesQuery(): string {
  return `$filter=(type eq '${NAMESPACE_TYPE}') $orderby=lastUpdated desc`;
}

/** thin-edge.io gateways that can scan (announce c8y_ScanAddressSpace), whose name contains `term`. */
export function scanGatewaysQuery(term: string): string {
  const name = queryValue(term.trim());
  const byName = name ? ` and name eq '*${name}*'` : '';
  return `$filter=(has(c8y_IsDevice) and c8y_SupportedOperations eq '${SCAN_OPERATION}'${byName}) $orderby=name`;
}
