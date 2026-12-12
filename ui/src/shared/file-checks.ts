/**
 * The editor's checks of one file, for the editor page and a gateway's OT connectors tab: the
 * schema of its kind, the protocol a saved library must keep, and the point libraries a connector
 * file references.
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */
import type { Config } from '../generated/config-builder';
import { type LibraryCatalog, badReferences } from './libraries';
import type { FileKind } from './naming';
import { type FieldProblem, type ValidationResult, describePointer, validateConnectorFile, validateLibraryFile } from './validation';

export interface FileChecks extends ValidationResult {
  /** Problems that do not block saving or installing, but need a look first. */
  warnings: FieldProblem[];
}

export interface FileCheckOptions {
  /** The libraries a connector file may reference; without it, references are not checked. */
  catalog?: LibraryCatalog;
  /** For a library whose type is fixed: the protocol the type names. */
  protocol?: string;
  /**
   * On a gateway's tab, a library name none of the catalog knows is a warning: a package can
   * install libraries the plugin doesn't know. A path stays a problem.
   */
  unknownLibrariesAsWarnings?: boolean;
}

export function checkFile(kind: FileKind, text: string, options: FileCheckOptions = {}): FileChecks {
  if (kind === 'library') {
    const result = validateLibraryFile(text);
    return { ...result, fields: result.config ? [...result.fields, ...protocolProblems(result.config, options.protocol)] : result.fields, warnings: [] };
  }
  const result = validateConnectorFile(text);
  if (!result.config || !options.catalog) {
    return { ...result, warnings: [] };
  }
  const bad = badReferences(result.config, options.catalog);
  const asWarning = (b: { path: boolean }) => !!options.unknownLibrariesAsWarnings && !b.path;
  return {
    ...result,
    fields: [...result.fields, ...bad.filter(b => !asWarning(b)).map(b => b.problem)],
    warnings: bad.filter(asWarning).map(b => b.problem),
  };
}

/** A library whose type is fixed must keep the protocol its type and path name. */
function protocolProblems(config: Config, fixed: string | undefined): FieldProblem[] {
  const protocol = config['library']?.protocol;
  if (!fixed || protocol === undefined || protocol === fixed) {
    return [];
  }
  const path = '/library/protocol';
  return [{ path, message: `must stay "${fixed}": the library's type and its folder on gateways name it`, label: describePointer(config, path) }];
}
