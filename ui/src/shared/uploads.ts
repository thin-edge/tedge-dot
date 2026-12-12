/**
 * The files the plugin uploads to send them to a gateway. An install keeps the upload of the last
 * successful send of a type, which the gateway's `c8y_Configuration_<type>` links to, and that of a
 * failed send after it; the others go once a send of that type finished. An upload is never
 * deleted while a send that uses it may still be picked up by the gateway.
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */
import { type OperationState, type WaitOptions, waitFor } from './wait';

/** The binary type of an install's upload, so that cleaning up never touches other binaries. */
export const INSTALL_BINARY_TYPE = 'tedge-dot-install';

/** One `c8y_DownloadConfigFile` operation of one configuration type. */
export interface SendRecord {
  id: string;
  creationTime: string;
  status: string;
  /** Its `c8y_DownloadConfigFile.url`. */
  url?: string;
}

const BINARY_PATH = /^\/inventory\/binaries\/(\d+)\/?$/;

/** The id of the binary at `url`, absolute or relative; undefined for any other URL. */
export function binaryIdOf(url: string | undefined): string | undefined {
  if (!url) {
    return undefined;
  }
  let path: string;
  try {
    path = new URL(url, 'https://relative.invalid').pathname;
  } catch {
    return undefined;
  }
  return BINARY_PATH.exec(path)?.[1];
}

const FINISHED = new Set(['SUCCESSFUL', 'FAILED']);

function time(send: SendRecord): number {
  const t = Date.parse(send.creationTime);
  return Number.isNaN(t) ? 0 : t;
}

/** Newest first; for equal times, the higher operation id first. */
function newestFirst(a: SendRecord, b: SendRecord): number {
  return time(b) - time(a) || (Number(b.id) || 0) - (Number(a.id) || 0);
}

/**
 * The install uploads (ids in `installBinaries`) that the finished sends of one type used and that
 * can go: all but the newest successful send's and that of the newest failed send after it. An
 * upload a kept send, or a send that hasn't finished, also uses stays.
 */
export function uploadsToDelete(sends: readonly SendRecord[], installBinaries: ReadonlySet<string>): string[] {
  const sorted = [...sends].sort(newestFirst);
  const kept = new Set<SendRecord>();
  const lastGood = sorted.find(s => s.status === 'SUCCESSFUL');
  if (lastGood) {
    kept.add(lastGood);
  }
  const failedAfter = sorted.find(s => s.status === 'FAILED' && (!lastGood || newestFirst(s, lastGood) < 0));
  if (failedAfter) {
    kept.add(failedAfter);
  }
  const protectedIds = new Set<string>();
  for (const send of sorted) {
    const id = binaryIdOf(send.url);
    if (id && (kept.has(send) || !FINISHED.has(send.status))) {
      protectedIds.add(id);
    }
  }
  const remove = new Set<string>();
  for (const send of sorted) {
    const id = binaryIdOf(send.url);
    if (id && FINISHED.has(send.status) && installBinaries.has(id) && !protectedIds.has(id)) {
      remove.add(id);
    }
  }
  return [...remove];
}

/** The platform calls of a send through a temporary upload. */
export interface UploadSendSteps<T> {
  /** Uploads the file; resolves with the binary's id and URL. */
  upload(): Promise<{ id: string; url: string }>;
  /** Creates the operation that sends the file at `url`; resolves with the operation id. */
  send(url: string): Promise<string>;
  /** The operation as it is now. */
  get(id: string): Promise<T>;
  /** Deletes the upload. */
  remove(id: string): Promise<void>;
}

/**
 * Uploads a file, sends it and waits until the operation succeeded or failed, then deletes the
 * upload. The upload stays while the send is pending, so that a gateway that picks it up later
 * still finds it: a timeout rejects without deleting it. A failed send rejects with its reason.
 */
export async function sendThroughUpload<T extends OperationState>(
  steps: UploadSendSteps<T>,
  what: string,
  wait?: WaitOptions
): Promise<T> {
  const upload = await steps.upload();
  let operationId: string;
  try {
    operationId = await steps.send(upload.url);
  } catch (e) {
    await steps.remove(upload.id).catch(() => undefined);
    throw e;
  }
  const done = await waitFor(
    async () => {
      const operation = await steps.get(operationId);
      return FINISHED.has(String(operation.status)) ? operation : undefined;
    },
    what,
    wait
  );
  await steps.remove(upload.id).catch(() => undefined);
  if (String(done.status) === 'FAILED') {
    throw new Error(`${what} failed${done.failureReason ? `: ${String(done.failureReason)}` : '.'}`);
  }
  return done;
}
