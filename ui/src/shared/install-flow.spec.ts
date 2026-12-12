import { type InstallInput, type InstallSteps, type Step, install } from './install-flow';
import { connectorFile, libraryFile } from './naming';

const PUMP = connectorFile('opcua-pump');
const METER = libraryFile('modbus', 'acme-meter');
const instant = { intervalMs: 1, timeoutMs: 50, sleep: () => Promise.resolve() };

/** A gateway whose operations finish as `outcomes` says, by operation id. */
function fakeSteps(options: { supported?: string[]; outcomes?: Record<string, { status: string; failureReason?: string }>; confirm?: boolean; libraries?: boolean } = {}) {
  const calls: string[] = [];
  let next = 0;
  const supported = new Set(options.supported ?? [PUMP.type]);
  const steps: InstallSteps = {
    missingTypes: async types => types.filter(t => !supported.has(t)),
    missingLibraries: async () => (options.libraries ? [{ file: METER, entry: { id: '7', name: 'Acme meter', url: '/inventory/binaries/700' } }] : []),
    declare: async (files, confirm) => {
      calls.push(`declare ${files.map(f => f.type).join(',')}`);
      await confirm('[[files]]');
      files.forEach(f => supported.add(f.type));
    },
    confirm: async q => {
      calls.push(['confirm', q.block ? 'block' : '', q.measurementChanges.length ? 'measurements' : '', q.warnings.length ? 'warnings' : ''].filter(Boolean).join(' '));
      return options.confirm ?? true;
    },
    upload: async file => {
      calls.push(`upload ${file.name}`);
      return '/inventory/binaries/900';
    },
    send: async (file, url) => {
      const id = `send-${++next}`;
      calls.push(`send ${file.name} ${url} ${id}`);
      return id;
    },
    operation: async id => options.outcomes?.[id] ?? { status: 'SUCCESSFUL' },
    requestSnapshot: async file => {
      calls.push(`read ${file.name}`);
      return 'read-1';
    },
    cleanUp: async file => {
      calls.push(`clean ${file.name}`);
    },
  };
  return { steps, calls };
}

const input = (over: Partial<InstallInput> = {}): InstallInput => ({
  file: PUMP,
  text: 'x',
  problems: [],
  warnings: [],
  measurementChanges: [],
  ...over,
});

async function run(steps: InstallSteps, i: InstallInput) {
  const reports: Step[][] = [];
  const result = await install(steps, i, s => reports.push(s), { sendWait: instant, readWait: instant });
  return { result, last: reports[reports.length - 1] ?? [] };
}

const stateOf = (steps: Step[], id: string) => steps.find(s => s.id === id)?.state;

describe('install', () => {
  it('sends a changed file, asks about renamed measurements once, and reads it back', async () => {
    const { steps, calls } = fakeSteps();
    const { result, last } = await run(steps, input({ measurementChanges: [{ device: 'Pump01', from: 'flow', to: 'flowRate' }] }));
    expect(result).toEqual({ kind: 'written' });
    expect(calls).toEqual(['confirm measurements', 'upload opcua-pump', 'send opcua-pump /inventory/binaries/900 send-1', 'clean opcua-pump', 'read opcua-pump']);
    expect(last.map(s => s.state)).toEqual(['done', 'skipped', 'skipped', 'done', 'done']);
  });

  it('declares a new file and asks only in the declaration', async () => {
    const { steps, calls } = fakeSteps({ supported: [] });
    const { result, last } = await run(steps, input({ warnings: ['acme-v2 unknown'] }));
    expect(result).toEqual({ kind: 'written' });
    expect(calls.slice(0, 2)).toEqual(['declare tedge-dot-opcua-pump', 'confirm block warnings']);
    expect(stateOf(last, 'declare')).toBe('done');
  });

  it('declares and installs a missing repository library first', async () => {
    const { steps, calls } = fakeSteps({ libraries: true });
    const { result, last } = await run(steps, input());
    expect(result).toEqual({ kind: 'written' });
    expect(calls.slice(0, 4)).toEqual([
      'declare tedge-dot-points.modbus.acme-meter',
      'confirm block',
      'send acme-meter /inventory/binaries/700 send-1',
      'upload opcua-pump',
    ]);
    expect(stateOf(last, 'libraries')).toBe('done');
  });

  it("sends an unchanged repository entry with its own binary", async () => {
    const { steps, calls } = fakeSteps();
    await run(steps, input({ entry: { id: '5', name: 'Press controller', url: '/inventory/binaries/500' } }));
    expect(calls).not.toContain('upload opcua-pump');
    expect(calls).toContain('send opcua-pump /inventory/binaries/500 send-1');
  });

  it('reports a failed send with its reason, cleans up, and still reads back', async () => {
    const { steps, calls } = fakeSteps({ outcomes: { 'send-1': { status: 'FAILED', failureReason: 'No space left on device (os error 28)' } } });
    const { result, last } = await run(steps, input());
    expect(result).toEqual({ kind: 'failed', reason: 'No space left on device (os error 28)' });
    expect(last.find(s => s.id === 'send')).toEqual({ id: 'send', state: 'failed', detail: 'No space left on device (os error 28)', operationId: 'send-1' });
    expect(calls).toEqual(expect.arrayContaining(['clean opcua-pump', 'read opcua-pump']));
  });

  it('leaves a send the gateway has not picked up pending, not failed', async () => {
    const { steps, calls } = fakeSteps({ outcomes: { 'send-1': { status: 'PENDING' } } });
    const { result, last } = await run(steps, input());
    expect(result).toEqual({ kind: 'pending' });
    expect(stateOf(last, 'send')).toBe('pending');
    expect(calls).not.toContain('clean opcua-pump');
  });

  it('stops on a problem without changing anything', async () => {
    const { steps, calls } = fakeSteps();
    const { result } = await run(steps, input({ problems: ['service name in use'] }));
    expect(result).toEqual({ kind: 'stopped', reason: 'service name in use' });
    expect(calls).toEqual([]);
  });

  it('changes nothing when the user cancels', async () => {
    const { steps, calls } = fakeSteps({ confirm: false });
    const { result } = await run(steps, input({ measurementChanges: [{ device: 'Pump01', from: 'flow' }] }));
    expect(result).toEqual({ kind: 'cancelled' });
    expect(calls).toEqual(['confirm measurements']);
  });

  it('changes nothing when the user cancels the declaration', async () => {
    const { steps, calls } = fakeSteps({ supported: [], confirm: false });
    const { result } = await run(steps, input());
    expect(result).toEqual({ kind: 'cancelled' });
    expect(calls).toEqual(['declare tedge-dot-opcua-pump', 'confirm block']);
  });
});
