/**
 * Installing one file on a gateway from its OT connectors tab: check, declare the file and the
 * repository libraries it needs, install those libraries, send the file, and read it back. Each
 * step reports its state and operation, so the tab shows where the install is.
 *
 * The send's status is the result: SUCCESSFUL means the gateway wrote the file. A send the
 * gateway has not picked up while the flow waits is pending, never a failure: the gateway runs it
 * when it connects, and the tab sees it then.
 *
 * Without Angular or the platform's services, so it is unit-tested with fakes; the tab provides
 * the real steps.
 */
import type { ManagedFile } from './naming';
import { RegistrationCancelled } from './register-flow';
import { type WaitOptions, waitFor } from './wait';

export type StepId = 'check' | 'declare' | 'libraries' | 'send' | 'readBack';
export type StepState = 'waiting' | 'running' | 'done' | 'skipped' | 'failed' | 'pending';

export interface Step {
  id: StepId;
  state: StepState;
  /** A type, a library name, an operation status or a failure reason, as the step has it. */
  detail?: string;
  operationId?: string;
}

/** A measurement the change renames (`to`) or removes. */
export interface MeasurementChange {
  device: string;
  from: string;
  to?: string;
}

/** A repository entry, as the flow sends it. */
export interface EntryRef {
  id: string;
  name: string;
  url: string;
}

export interface LibraryToSend {
  file: ManagedFile;
  entry: EntryRef;
}

export interface InstallInput {
  file: ManagedFile;
  text: string;
  /** Problems stop the install. */
  problems: readonly string[];
  /** Warnings need the user's go-ahead. */
  warnings: readonly string[];
  /** Measurements the change renames or removes, which need the user's go-ahead. */
  measurementChanges: readonly MeasurementChange[];
  /** The repository entry this text is, unchanged: sent with its own binary, nothing uploaded. */
  entry?: EntryRef;
}

/** What the user is asked to confirm, once per install. */
export interface Confirmation {
  /** The `[[files]]` entries a declaration appends, when there are any. */
  block?: string;
  warnings: readonly string[];
  measurementChanges: readonly MeasurementChange[];
}

/** The platform calls the flow needs, for one gateway. */
export interface InstallSteps {
  /** The types among `types` the gateway doesn't support now. */
  missingTypes(types: readonly string[]): Promise<string[]>;
  /** The repository libraries `text` references that the gateway doesn't support. */
  missingLibraries(text: string): Promise<LibraryToSend[]>;
  /**
   * Declares `files` in the gateway's tedge-configuration-plugin.toml and waits until the gateway
   * supports them; `confirm` gets the block to append. Throws when the user cancels.
   */
  declare(files: readonly ManagedFile[], confirm: (block: string) => Promise<boolean>): Promise<void>;
  /** Asks the user; false cancels the install. */
  confirm(question: Confirmation): Promise<boolean>;
  /** Uploads `text` for `file`; resolves with the upload's URL. */
  upload(file: ManagedFile, text: string): Promise<string>;
  /** Sends the binary at `url` as the gateway's `file`; resolves with the operation id. */
  send(file: ManagedFile, url: string, name: string): Promise<string>;
  /** An operation's status and failure reason. */
  operation(id: string): Promise<{ status?: string; failureReason?: string }>;
  /** Asks the gateway for a snapshot of `file`; resolves with the operation id. */
  requestSnapshot(file: ManagedFile): Promise<string>;
  /** Deletes the uploads earlier sends of `file` no longer need. */
  cleanUp(file: ManagedFile): Promise<void>;
}

export type InstallResult =
  | { kind: 'written' }
  | { kind: 'failed'; reason: string }
  | { kind: 'pending' }
  | { kind: 'cancelled' }
  | { kind: 'stopped'; reason: string };

export interface InstallOptions {
  /** How long the flow follows a send or a library's send. */
  sendWait?: WaitOptions;
  /** How long the flow follows the read-back. */
  readWait?: WaitOptions;
}

/** Thrown by a step when the user cancels, e.g. the declaration's confirmation. */
export class InstallCancelled extends Error {
  constructor() {
    super('Cancelled.');
  }
}

const FINISHED = ['SUCCESSFUL', 'FAILED'];

export async function install(
  steps: InstallSteps,
  input: InstallInput,
  report: (steps: Step[]) => void,
  options: InstallOptions = {}
): Promise<InstallResult> {
  const state: Step[] = (['check', 'declare', 'libraries', 'send', 'readBack'] as StepId[]).map(id => ({ id, state: 'waiting' }));
  const set = (id: StepId, change: Omit<Step, 'id'>) => {
    const i = state.findIndex(s => s.id === id);
    state[i] = { id, ...change };
    report(state.map(s => ({ ...s })));
  };

  // Check.
  if (input.problems.length) {
    set('check', { state: 'failed', detail: input.problems[0] });
    return { kind: 'stopped', reason: input.problems[0] };
  }
  set('check', { state: 'done', detail: input.warnings.length ? `${input.warnings.length} warning${input.warnings.length === 1 ? '' : 's'}` : undefined });

  try {
    // Declare, asking once: in the declaration's confirmation when there is one.
    set('declare', { state: 'running' });
    const libraries = input.file.kind === 'connector' ? await steps.missingLibraries(input.text) : [];
    const missing = await steps.missingTypes([input.file.type, ...libraries.map(l => l.file.type)]);
    const toDeclare = [input.file, ...libraries.map(l => l.file)].filter(f => missing.includes(f.type));
    const question = { warnings: input.warnings, measurementChanges: input.measurementChanges };
    if (toDeclare.length) {
      await steps.declare(toDeclare, async block => {
        if (!(await steps.confirm({ ...question, block }))) {
          throw new InstallCancelled();
        }
        return true;
      });
      set('declare', { state: 'done', detail: toDeclare.map(f => f.type).join(', ') });
    } else {
      if ((question.warnings.length || question.measurementChanges.length) && !(await steps.confirm(question))) {
        throw new InstallCancelled();
      }
      set('declare', { state: 'skipped', detail: input.file.type });
    }

    // Libraries the file needs go first, from the repository.
    if (libraries.length) {
      for (const library of libraries) {
        set('libraries', { state: 'running', detail: library.file.name });
        const id = await steps.send(library.file, library.entry.url, library.entry.name);
        const done = await follow(steps, id, options.sendWait, status => set('libraries', { state: 'running', detail: `${library.file.name}: ${status}`, operationId: id }));
        if (!done) {
          set('libraries', { state: 'pending', detail: library.file.name, operationId: id });
          return { kind: 'pending' };
        }
        if (done.status === 'FAILED') {
          const reason = done.failureReason ?? '';
          set('libraries', { state: 'failed', detail: `${library.file.name}: ${reason}`, operationId: id });
          return { kind: 'failed', reason };
        }
      }
      set('libraries', { state: 'done', detail: libraries.map(l => l.file.name).join(', ') });
    } else {
      set('libraries', { state: 'skipped' });
    }

    // Send.
    set('send', { state: 'running' });
    const url = input.entry ? input.entry.url : await steps.upload(input.file, input.text);
    const sendId = await steps.send(input.file, url, input.entry?.name ?? `${input.file.name}.toml`);
    set('send', { state: 'running', detail: 'PENDING', operationId: sendId });
    const sent = await follow(steps, sendId, options.sendWait, status => set('send', { state: 'running', detail: status, operationId: sendId }));
    if (!sent) {
      set('send', { state: 'pending', detail: 'PENDING', operationId: sendId });
      return { kind: 'pending' };
    }
    await steps.cleanUp(input.file).catch(() => undefined);
    const failed = sent.status === 'FAILED';
    const reason = sent.failureReason ?? '';
    set('send', failed ? { state: 'failed', detail: reason, operationId: sendId } : { state: 'done', detail: 'SUCCESSFUL', operationId: sendId });

    // Read back what the gateway has now, after a failure too.
    set('readBack', { state: 'running' });
    try {
      const readId = await steps.requestSnapshot(input.file);
      set('readBack', { state: 'running', operationId: readId });
      const read = await follow(steps, readId, options.readWait ?? { timeoutMs: 60 * 1000 });
      if (!read) {
        set('readBack', { state: 'pending', operationId: readId });
      } else if (read.status === 'FAILED') {
        set('readBack', { state: 'failed', detail: read.failureReason ?? '', operationId: readId });
      } else {
        set('readBack', { state: 'done', operationId: readId });
      }
    } catch (e) {
      set('readBack', { state: 'failed', detail: message(e) });
    }
    return failed ? { kind: 'failed', reason } : { kind: 'written' };
  } catch (e) {
    const running = state.find(s => s.state === 'running');
    if (e instanceof InstallCancelled || e instanceof RegistrationCancelled) {
      if (running) set(running.id, { state: 'waiting' });
      return { kind: 'cancelled' };
    }
    if (running) set(running.id, { state: 'failed', detail: message(e), operationId: running.operationId });
    return { kind: 'stopped', reason: message(e) };
  }
}

/**
 * Follows an operation until it is SUCCESSFUL or FAILED, telling each new status; undefined when
 * the wait ends first.
 */
async function follow(
  steps: InstallSteps,
  id: string,
  wait: WaitOptions | undefined,
  onStatus?: (status: string) => void
): Promise<{ status?: string; failureReason?: string } | undefined> {
  let last: string | undefined;
  try {
    return await waitFor(
      async () => {
        const op = await steps.operation(id);
        const status = String(op.status ?? 'PENDING');
        if (status !== last) {
          last = status;
          onStatus?.(status);
        }
        return FINISHED.includes(status) ? op : undefined;
      },
      'the operation',
      wait ?? { timeoutMs: 2 * 60 * 1000 }
    );
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('Timed out')) {
      return undefined;
    }
    throw e;
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
