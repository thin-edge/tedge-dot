import { type SendRecord, type UploadSendSteps, binaryIdOf, sendThroughUpload, uploadsToDelete } from './uploads';

const HOST = 'https://t1.example.com';
const send = (id: string, creationTime: string, status: string, binary?: string): SendRecord => ({
  id,
  creationTime,
  status,
  url: binary ? `${HOST}/inventory/binaries/${binary}` : undefined,
});

describe('binaryIdOf', () => {
  it('reads the id of an absolute or relative binary URL', () => {
    expect(binaryIdOf('https://t1.example.com/inventory/binaries/7281691979')).toBe('7281691979');
    expect(binaryIdOf('/inventory/binaries/42')).toBe('42');
    expect(binaryIdOf('/inventory/binaries/42/')).toBe('42');
  });

  it('is undefined for other URLs', () => {
    expect(binaryIdOf(undefined)).toBeUndefined();
    expect(binaryIdOf('')).toBeUndefined();
    expect(binaryIdOf('https://example.com/files/opcua-pump.toml')).toBeUndefined();
    expect(binaryIdOf('/inventory/managedObjects/42')).toBeUndefined();
    expect(binaryIdOf('/inventory/binaries/abc')).toBeUndefined();
    expect(binaryIdOf('/x/inventory/binaries/42')).toBeUndefined();
  });
});

describe('uploadsToDelete', () => {
  const uploads = new Set(['1', '2', '3', '4']);

  it('deletes the previous upload after a second successful install', () => {
    const sends = [send('11', '2026-12-11T10:00:00Z', 'SUCCESSFUL', '1'), send('12', '2026-12-12T10:00:00Z', 'SUCCESSFUL', '2')];
    expect(uploadsToDelete(sends, uploads)).toEqual(['1']);
  });

  it('keeps the last good upload and a failed one after it', () => {
    const sends = [send('11', '2026-12-11T10:00:00Z', 'SUCCESSFUL', '1'), send('12', '2026-12-12T10:00:00Z', 'FAILED', '2')];
    expect(uploadsToDelete(sends, uploads)).toEqual([]);
    // A later successful install deletes both.
    sends.push(send('13', '2026-12-12T11:00:00Z', 'SUCCESSFUL', '3'));
    expect(uploadsToDelete(sends, uploads).sort()).toEqual(['1', '2']);
  });

  it('keeps only the newest failed upload after the last good one', () => {
    const sends = [
      send('11', '2026-12-11T10:00:00Z', 'SUCCESSFUL', '1'),
      send('12', '2026-12-12T10:00:00Z', 'FAILED', '2'),
      send('13', '2026-12-12T11:00:00Z', 'FAILED', '3'),
    ];
    expect(uploadsToDelete(sends, uploads)).toEqual(['2']);
  });

  it('keeps the newest failed upload when nothing succeeded', () => {
    const sends = [send('11', '2026-12-11T10:00:00Z', 'FAILED', '1'), send('12', '2026-12-12T10:00:00Z', 'FAILED', '2')];
    expect(uploadsToDelete(sends, uploads)).toEqual(['1']);
  });

  it('never deletes a repository entry or another binary', () => {
    const sends = [send('11', '2026-12-11T10:00:00Z', 'SUCCESSFUL', '99'), send('12', '2026-12-12T10:00:00Z', 'SUCCESSFUL', '2')];
    expect(uploadsToDelete(sends, uploads)).toEqual([]);
  });

  it('keeps an upload a pending send or a kept send also uses', () => {
    const sends = [
      send('11', '2026-12-11T10:00:00Z', 'SUCCESSFUL', '1'),
      send('12', '2026-12-11T11:00:00Z', 'SUCCESSFUL', '2'),
      send('13', '2026-12-12T09:00:00Z', 'SUCCESSFUL', '3'),
      send('14', '2026-12-12T10:00:00Z', 'PENDING', '1'),
      // An older send of the upload that is kept.
      send('10', '2026-12-10T10:00:00Z', 'SUCCESSFUL', '3'),
    ];
    expect(uploadsToDelete(sends, uploads)).toEqual(['2']);
  });

  it('lists each upload once, and ignores sends without a binary', () => {
    const sends = [
      send('11', '2026-12-10T10:00:00Z', 'SUCCESSFUL', '1'),
      send('12', '2026-12-11T10:00:00Z', 'FAILED', '1'),
      send('13', '2026-12-11T11:00:00Z', 'SUCCESSFUL', '1'),
      send('14', '2026-12-11T12:00:00Z', 'SUCCESSFUL'),
      send('15', '2026-12-12T10:00:00Z', 'SUCCESSFUL', '2'),
    ];
    // Upload 1, used by three older sends, is listed once; the send without a binary is skipped.
    expect(uploadsToDelete(sends, uploads)).toEqual(['1']);
  });

  it('orders by time, not by the order of the list', () => {
    const sends = [send('12', '2026-12-12T10:00:00Z', 'SUCCESSFUL', '2'), send('11', '2026-12-12T09:00:00.000+00:00', 'SUCCESSFUL', '1')];
    expect(uploadsToDelete(sends, uploads)).toEqual(['1']);
  });
});

/** A clock that only moves when the code under test sleeps. */
function fakeTime() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms) };
}

function fakeSteps(states: string[], failureReason?: string) {
  const removed: string[] = [];
  const sentUrls: string[] = [];
  const steps: UploadSendSteps<{ status?: string; failureReason?: string }> = {
    upload: async () => ({ id: '77', url: `${HOST}/inventory/binaries/77` }),
    send: async url => {
      sentUrls.push(url);
      return '501';
    },
    get: async () => ({ status: states.length > 1 ? states.shift() : states[0], failureReason }),
    remove: async id => void removed.push(id),
  };
  return { steps, removed, sentUrls };
}

describe('sendThroughUpload', () => {
  it('sends the upload and deletes it after success', async () => {
    const { steps, removed, sentUrls } = fakeSteps(['PENDING', 'EXECUTING', 'SUCCESSFUL']);
    const done = await sendThroughUpload(steps, 'Sending the list of managed files', fakeTime());
    expect(done.status).toBe('SUCCESSFUL');
    expect(sentUrls).toEqual([`${HOST}/inventory/binaries/77`]);
    expect(removed).toEqual(['77']);
  });

  it('deletes the upload after a failure and rejects with the reason', async () => {
    const { steps, removed } = fakeSteps(['EXECUTING', 'FAILED'], 'Permission denied');
    await expect(sendThroughUpload(steps, 'Sending the list of managed files', fakeTime())).rejects.toThrow(
      'Sending the list of managed files failed: Permission denied'
    );
    expect(removed).toEqual(['77']);
  });

  it('keeps the upload while the send is pending', async () => {
    const { steps, removed } = fakeSteps(['PENDING']);
    await expect(
      sendThroughUpload(steps, 'the list of managed files', { ...fakeTime(), intervalMs: 1000, timeoutMs: 5000 })
    ).rejects.toThrow('Timed out waiting for the list of managed files.');
    expect(removed).toEqual([]);
  });

  it('deletes the upload when the operation cannot be created', async () => {
    const { steps, removed } = fakeSteps(['SUCCESSFUL']);
    steps.send = async () => {
      throw new Error('Forbidden');
    };
    await expect(sendThroughUpload(steps, 'x', fakeTime())).rejects.toThrow('Forbidden');
    expect(removed).toEqual(['77']);
  });

  it('does not fail when the upload cannot be deleted', async () => {
    const { steps } = fakeSteps(['SUCCESSFUL']);
    steps.remove = async () => {
      throw new Error('Not found');
    };
    await expect(sendThroughUpload(steps, 'x', fakeTime())).resolves.toEqual({ status: 'SUCCESSFUL' });
  });
});
