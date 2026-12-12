/**
 * The files of a gateway's OT connectors tab and the status of each, from what Cumulocity already
 * holds: the types the gateway supports, its `c8y_Configuration_<type>` records of the last send,
 * the newest snapshot of each type, its newest configuration operations, and the unsent drafts.
 * Cumulocity is the only writer of these files, so the last send, or a newer snapshot with other
 * content, is the file on the gateway; nothing here asks the gateway.
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */
import type { Draft } from './drafts';
import { changeCount } from './line-diff';
import { missingOnGateway } from './missing-file';
import { type ManagedFile, fileOfType } from './naming';

/** The part of a `c8y_UploadConfigFile` or `c8y_DownloadConfigFile` operation the list needs. */
export interface ConfigOp {
  id?: string;
  creationTime?: string;
  status?: string;
  failureReason?: string;
  c8y_UploadConfigFile?: { type?: string };
  c8y_DownloadConfigFile?: { type?: string; url?: string };
}

/** The newest snapshot event of a type. */
export interface Snapshot {
  id: string;
  time: string;
}

export interface GatewayInputs {
  /** The gateway's managed object. */
  device: object;
  /** The gateway's newest configuration operations, in any order. */
  operations: readonly ConfigOp[];
  /** The newest snapshot of each type. */
  snapshots: ReadonlyMap<string, Snapshot>;
  /** The unsent drafts, by type. */
  drafts: ReadonlyMap<string, Draft>;
  /**
   * For a type whose newest snapshot is newer than its last send: whether both hold the same
   * text. Absent while it is not known.
   */
  sameAsSent?: ReadonlyMap<string, boolean>;
}

export type FileStatus =
  | { kind: 'written'; time: string }
  | { kind: 'read'; time: string }
  | { kind: 'reading' }
  | { kind: 'installing'; status: string }
  | { kind: 'failed'; time: string; reason: string }
  | { kind: 'missing' }
  | { kind: 'new' }
  | { kind: 'unknown' };

/** Where the content of a file comes from: the file last sent, or a snapshot. */
export type ContentSource = { kind: 'sent'; url: string; time: string } | { kind: 'snapshot'; id: string; time: string };

export interface GatewayFile {
  file: ManagedFile;
  status: FileStatus;
  source?: ContentSource;
  /** The number of places where the draft differs from the gateway's content. */
  changes: number;
  draft?: Draft;
}

const RUNNING = new Set(['PENDING', 'EXECUTING']);

function time(value: string | undefined): number {
  const t = Date.parse(value ?? '');
  return Number.isNaN(t) ? 0 : t;
}

/** The newest of `operations`; for equal times, the one with the higher id. */
function newest(operations: Iterable<ConfigOp>): ConfigOp | undefined {
  let found: ConfigOp | undefined;
  for (const op of operations) {
    if (
      !found ||
      time(op.creationTime) > time(found.creationTime) ||
      (time(op.creationTime) === time(found.creationTime) && (Number(op.id) || 0) > (Number(found.id) || 0))
    ) {
      found = op;
    }
  }
  return found;
}

function supportedTypes(device: object): string[] {
  const types = (device as { c8y_SupportedConfigurations?: unknown }).c8y_SupportedConfigurations;
  return Array.isArray(types) ? types.filter((t): t is string => typeof t === 'string') : [];
}

const sends = (operations: readonly ConfigOp[], type: string) =>
  operations.filter(op => op.c8y_DownloadConfigFile?.type === type);

/**
 * The last successful send of `type`: the newest successful `c8y_DownloadConfigFile` operation
 * among the operations, otherwise the gateway's `c8y_Configuration_<type>` record, which it keeps
 * only for a type it still supports.
 */
export function lastSend(inputs: Pick<GatewayInputs, 'device' | 'operations'>, type: string): { time: string; url: string } | undefined {
  const op = newest(sends(inputs.operations, type).filter(o => o.status === 'SUCCESSFUL' && o.c8y_DownloadConfigFile?.url));
  if (op) {
    return { time: op.creationTime ?? '', url: op.c8y_DownloadConfigFile!.url! };
  }
  if (!supportedTypes(inputs.device).includes(type)) {
    return undefined;
  }
  const record = (inputs.device as Record<string, unknown>)[`c8y_Configuration_${type}`] as { time?: unknown; url?: unknown } | undefined;
  if (record && typeof record === 'object' && typeof record.url === 'string' && record.url) {
    return { time: typeof record.time === 'string' ? record.time : '', url: record.url };
  }
  return undefined;
}

function sourceOf(
  send: { time: string; url: string } | undefined,
  snapshot: Snapshot | undefined,
  sameAsSent: boolean | undefined
): ContentSource | undefined {
  if (send && (!snapshot || time(snapshot.time) <= time(send.time) || sameAsSent !== false)) {
    return { kind: 'sent', url: send.url, time: send.time };
  }
  return snapshot ? { kind: 'snapshot', id: snapshot.id, time: snapshot.time } : undefined;
}

function statusOf(
  type: string,
  operations: readonly ConfigOp[],
  send: { time: string } | undefined,
  source: ContentSource | undefined
): FileStatus {
  const typeSends = sends(operations, type);
  const lastSendOp = newest(typeSends);
  if (lastSendOp && RUNNING.has(lastSendOp.status ?? '')) {
    return { kind: 'installing', status: lastSendOp.status! };
  }
  const lastRequest = newest(operations.filter(op => op.c8y_UploadConfigFile?.type === type));
  if (lastRequest && RUNNING.has(lastRequest.status ?? '')) {
    return { kind: 'reading' };
  }
  if (missingOnGateway(operations, type)) {
    return { kind: 'missing' };
  }
  const finished = newest(typeSends.filter(op => op.status === 'SUCCESSFUL' || op.status === 'FAILED'));
  if (finished?.status === 'FAILED' && (!send || time(finished.creationTime) > time(send.time))) {
    return { kind: 'failed', time: finished.creationTime ?? '', reason: finished.failureReason ?? '' };
  }
  if (source?.kind === 'sent') {
    return { kind: 'written', time: source.time };
  }
  if (source?.kind === 'snapshot') {
    return { kind: 'read', time: source.time };
  }
  return { kind: 'unknown' };
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Connector files first, then point libraries, each by file name. */
function compareFiles(a: ManagedFile, b: ManagedFile): number {
  if (a.kind !== b.kind) {
    return a.kind === 'connector' ? -1 : 1;
  }
  return compareText(a.name, b.name) || compareText(a.protocol ?? '', b.protocol ?? '');
}

/**
 * The gateway's managed files with their status, and the new files drafted on the tab that the
 * gateway doesn't support yet. Connector files come first, then point libraries, each by name.
 */
export function gatewayFiles(inputs: GatewayInputs): GatewayFile[] {
  const supported = new Set(supportedTypes(inputs.device));
  const files: ManagedFile[] = [];
  for (const type of supported) {
    const file = fileOfType(type);
    if (file) {
      files.push(file);
    }
  }
  for (const [type, draft] of inputs.drafts) {
    const file = draft.isNew && !supported.has(type) ? fileOfType(type) : undefined;
    if (file) {
      files.push(file);
    }
  }
  return files.sort(compareFiles).map(file => {
    const draft = inputs.drafts.get(file.type);
    const changes = draft ? changeCount(draft.base, draft.text) : 0;
    if (!supported.has(file.type)) {
      return { file, status: { kind: 'new' }, changes, draft };
    }
    const send = lastSend(inputs, file.type);
    const source = sourceOf(send, inputs.snapshots.get(file.type), inputs.sameAsSent?.get(file.type));
    const status = statusOf(file.type, inputs.operations, send, source);
    return { file, status, ...(source ? { source } : {}), changes, ...(draft ? { draft } : {}) };
  });
}
