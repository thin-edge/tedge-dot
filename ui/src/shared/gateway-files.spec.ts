import type { Draft } from './drafts';
import { type ConfigOp, type GatewayInputs, type Snapshot, gatewayFiles, lastSend } from './gateway-files';

const PUMP = 'tedge-dot-opcua-pump';
const HOST = 'https://t1.example.com';
const binary = (id: string) => `${HOST}/inventory/binaries/${id}`;

/** A gateway like the demo one: other files, a library, and a record of a file it no longer supports. */
function device(extra: Record<string, unknown> = {}): object {
  return {
    c8y_SupportedConfigurations: [
      'mosquitto.conf',
      'tedge-configuration-plugin',
      PUMP,
      'tedge-dot-points.modbus.energy-meter',
      'tedge-dot-modbus-press',
      'tedge.toml',
    ],
    'c8y_Configuration_tedge-dot-line-3': { name: 'tedge-dot-line-3', time: '2026-11-23T15:45:37.364Z', type: 'tedge-dot-line-3', url: binary('9881593116') },
    ...extra,
  };
}

const sendOp = (id: string, creationTime: string, status: string, url = binary(`b${id}`), failureReason?: string, type = PUMP): ConfigOp => ({
  id,
  creationTime,
  status,
  failureReason,
  c8y_DownloadConfigFile: { type, url },
});
const requestOp = (id: string, creationTime: string, status: string, failureReason?: string, type = PUMP): ConfigOp => ({
  id,
  creationTime,
  status,
  failureReason,
  c8y_UploadConfigFile: { type },
});
const draft = (text: string, base: string, extra: Partial<Draft> = {}): Draft => ({
  text,
  base,
  started: '2026-12-12T09:00:00.000Z',
  kind: 'connector',
  ...extra,
});
const NOT_FOUND = 'Config file not found: /etc/tedge/plugins/ot/opcua-pump.toml';

function inputs(over: Partial<GatewayInputs> = {}): GatewayInputs {
  return { device: device(), operations: [], snapshots: new Map(), drafts: new Map(), ...over };
}

const pump = (over: Partial<GatewayInputs> = {}) => gatewayFiles(inputs(over)).find(f => f.file.type === PUMP)!;

describe('gatewayFiles', () => {
  it('lists the managed files, connector files first, each by name', () => {
    const files = gatewayFiles(inputs());
    expect(files.map(f => f.file.type)).toEqual(['tedge-dot-modbus-press', PUMP, 'tedge-dot-points.modbus.energy-meter']);
    expect(files[2].file).toMatchObject({ kind: 'library', protocol: 'modbus', name: 'energy-meter' });
    // tedge-dot-line-3 has a record but isn't supported any more.
    expect(files.some(f => f.file.type === 'tedge-dot-line-3')).toBe(false);
  });

  it('shows a file without send or snapshot as unknown', () => {
    expect(pump()).toEqual({ file: expect.objectContaining({ type: PUMP }), status: { kind: 'unknown' }, changes: 0 });
  });

  it('shows the last successful send as written', () => {
    const file = pump({
      operations: [sendOp('1', '2026-12-10T08:00:00Z', 'SUCCESSFUL'), sendOp('2', '2026-12-11T10:33:36Z', 'SUCCESSFUL', binary('7281691979'))],
    });
    expect(file.status).toEqual({ kind: 'written', time: '2026-12-11T10:33:36Z' });
    expect(file.source).toEqual({ kind: 'sent', url: binary('7281691979'), time: '2026-12-11T10:33:36Z' });
  });

  it('falls back to the gateway record of the last send', () => {
    const record = { name: PUMP, time: '2026-12-11T10:33:38.218Z', type: PUMP, url: binary('7281691979') };
    const file = pump({ device: device({ [`c8y_Configuration_${PUMP}`]: record }) });
    expect(file.status).toEqual({ kind: 'written', time: '2026-12-11T10:33:38.218Z' });
    expect(file.source).toEqual({ kind: 'sent', url: binary('7281691979'), time: '2026-12-11T10:33:38.218Z' });
  });

  it('shows a file only read as read', () => {
    const snapshots = new Map<string, Snapshot>([[PUMP, { id: 'e1', time: '2026-12-12T09:12:00Z' }]]);
    const file = pump({ snapshots });
    expect(file.status).toEqual({ kind: 'read', time: '2026-12-12T09:12:00Z' });
    expect(file.source).toEqual({ kind: 'snapshot', id: 'e1', time: '2026-12-12T09:12:00Z' });
  });

  describe('a snapshot newer than the last send', () => {
    const operations = [sendOp('2', '2026-12-11T10:33:36Z', 'SUCCESSFUL')];
    const snapshots = new Map<string, Snapshot>([[PUMP, { id: 'e2', time: '2026-12-11T10:34:00Z' }]]);

    it('shows the send while it is not known whether both are the same', () => {
      expect(pump({ operations, snapshots }).status).toEqual({ kind: 'written', time: '2026-12-11T10:33:36Z' });
    });

    it('shows the send when both are the same', () => {
      expect(pump({ operations, snapshots, sameAsSent: new Map([[PUMP, true]]) }).status.kind).toBe('written');
    });

    it('shows the snapshot when it holds other content', () => {
      const file = pump({ operations, snapshots, sameAsSent: new Map([[PUMP, false]]) });
      expect(file.status).toEqual({ kind: 'read', time: '2026-12-11T10:34:00Z' });
      expect(file.source).toEqual({ kind: 'snapshot', id: 'e2', time: '2026-12-11T10:34:00Z' });
    });

    it('ignores an older snapshot', () => {
      const older = new Map<string, Snapshot>([[PUMP, { id: 'e0', time: '2026-12-11T10:00:00Z' }]]);
      expect(pump({ operations, snapshots: older, sameAsSent: new Map([[PUMP, false]]) }).status.kind).toBe('written');
    });
  });

  describe('status precedence', () => {
    const good = sendOp('1', '2026-12-11T10:00:00Z', 'SUCCESSFUL');

    it('shows a running send as installing, before a running snapshot request', () => {
      for (const status of ['PENDING', 'EXECUTING']) {
        const file = pump({ operations: [good, requestOp('2', '2026-12-12T10:00:00Z', 'EXECUTING'), sendOp('3', '2026-12-12T10:00:01Z', status)] });
        expect(file.status).toEqual({ kind: 'installing', status });
        // The content is still the last successful send.
        expect(file.source?.kind).toBe('sent');
      }
    });

    it('shows a running snapshot request as reading', () => {
      expect(pump({ operations: [good, requestOp('2', '2026-12-12T10:00:00Z', 'PENDING')] }).status).toEqual({ kind: 'reading' });
    });

    it('shows a file the gateway lacks as missing', () => {
      expect(pump({ operations: [good, requestOp('2', '2026-12-12T10:00:00Z', 'FAILED', NOT_FOUND)] }).status).toEqual({ kind: 'missing' });
    });

    it('shows a failed send as failed until the next successful one', () => {
      const failed = sendOp('2', '2026-12-12T10:33:36Z', 'FAILED', binary('b2'), 'No space left on device (os error 28)');
      const file = pump({ operations: [good, failed] });
      expect(file.status).toEqual({ kind: 'failed', time: '2026-12-12T10:33:36Z', reason: 'No space left on device (os error 28)' });
      // The gateway kept the previous file.
      expect(file.source).toEqual({ kind: 'sent', url: binary('b1'), time: '2026-12-11T10:00:00Z' });
      expect(pump({ operations: [good, failed, sendOp('3', '2026-12-12T11:00:00Z', 'SUCCESSFUL')] }).status.kind).toBe('written');
      // A later snapshot request doesn't clear it.
      expect(pump({ operations: [good, failed, requestOp('4', '2026-12-12T11:00:00Z', 'SUCCESSFUL')] }).status.kind).toBe('failed');
    });

    it('shows a failed send without a reason', () => {
      expect(pump({ operations: [sendOp('2', '2026-12-12T10:00:00Z', 'FAILED')] }).status).toEqual({ kind: 'failed', time: '2026-12-12T10:00:00Z', reason: '' });
    });

    it('compares a failed send with the gateway record of a later send', () => {
      const record = { name: PUMP, time: '2026-12-12T11:00:00Z', type: PUMP, url: binary('77') };
      const file = pump({ device: device({ [`c8y_Configuration_${PUMP}`]: record }), operations: [sendOp('2', '2026-12-12T10:00:00Z', 'FAILED')] });
      expect(file.status).toEqual({ kind: 'written', time: '2026-12-12T11:00:00Z' });
    });

    it('looks at operations of the file type only', () => {
      const other = sendOp('9', '2026-12-12T12:00:00Z', 'EXECUTING', binary('x'), undefined, 'tedge-dot-modbus-press');
      expect(pump({ operations: [good, other] }).status.kind).toBe('written');
    });
  });

  describe('drafts', () => {
    it('counts the changes of a draft', () => {
      const drafts = new Map([[PUMP, draft('a\nflowRate\nc', 'a\nflow\nc')]]);
      const file = pump({ drafts });
      expect(file.changes).toBe(1);
      expect(file.draft).toBe(drafts.get(PUMP));
    });

    it('lists a new file in its group', () => {
      const drafts = new Map([
        ['tedge-dot-line2-press', draft('[connector]\nprotocol = "modbus"\n', '', { isNew: true })],
        ['tedge-dot-points.opcua.valves', draft('[[points]]\n', '', { isNew: true, kind: 'library', protocol: 'opcua' })],
      ]);
      const files = gatewayFiles(inputs({ drafts }));
      expect(files.map(f => f.file.type)).toEqual([
        'tedge-dot-line2-press',
        'tedge-dot-modbus-press',
        PUMP,
        'tedge-dot-points.modbus.energy-meter',
        'tedge-dot-points.opcua.valves',
      ]);
      expect(files[0]).toMatchObject({ status: { kind: 'new' }, changes: 1 });
      expect(files[0].source).toBeUndefined();
    });

    it('shows a new file the gateway already supports once, with its status', () => {
      const drafts = new Map([[PUMP, draft('text', '', { isNew: true })]]);
      const files = gatewayFiles(inputs({ drafts, operations: [requestOp('1', '2026-12-12T10:00:00Z', 'FAILED', NOT_FOUND)] }));
      expect(files.filter(f => f.file.type === PUMP)).toHaveLength(1);
      expect(files.find(f => f.file.type === PUMP)).toMatchObject({ status: { kind: 'missing' }, changes: 1 });
    });

    it('ignores a draft of a file the gateway no longer supports', () => {
      const drafts = new Map([['tedge-dot-line-3', draft('changed', 'base')]]);
      expect(gatewayFiles(inputs({ drafts })).some(f => f.file.type === 'tedge-dot-line-3')).toBe(false);
    });
  });
});

describe('lastSend', () => {
  it('takes the newest successful send with a file', () => {
    const operations = [
      sendOp('1', '2026-12-10T08:00:00Z', 'SUCCESSFUL', binary('1')),
      sendOp('2', '2026-12-11T08:00:00Z', 'FAILED', binary('2')),
      sendOp('3', '2026-12-12T08:00:00Z', 'EXECUTING', binary('3')),
    ];
    expect(lastSend({ device: device(), operations }, PUMP)).toEqual({ time: '2026-12-10T08:00:00Z', url: binary('1') });
  });

  it('uses the record of a supported type only', () => {
    expect(lastSend({ device: device(), operations: [] }, 'tedge-dot-line-3')).toBeUndefined();
    const supported = device({ c8y_SupportedConfigurations: ['tedge-dot-line-3'] });
    expect(lastSend({ device: supported, operations: [] }, 'tedge-dot-line-3')).toEqual({ time: '2026-11-23T15:45:37.364Z', url: binary('9881593116') });
  });

  it('is undefined without a send', () => {
    expect(lastSend({ device: device(), operations: [] }, PUMP)).toBeUndefined();
  });
});
