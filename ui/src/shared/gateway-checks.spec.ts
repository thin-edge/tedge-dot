import {
  compareVersions,
  deviceNameClashes,
  effectiveServiceName,
  offlineSince,
  serviceNameClash,
  tedgeDotVersion,
  thinEdgeVersion,
  versionWarnings,
} from './gateway-checks';

const connector = (serviceName: string | undefined, devices: string[] = [], protocol = 'modbus') =>
  [
    '[connector]',
    `protocol = "${protocol}"`,
    serviceName ? `service_name = "${serviceName}"` : '',
    ...devices.map(d => `\n[[device]]\nname = "${d.replace(' (disabled)', '')}"${d.endsWith('(disabled)') ? '\nenabled = false' : ''}`),
  ].join('\n');

const PRESS = { name: 'modbus-press', text: connector('tedge-dot-modbus-press', ['press1', 'press2']) };
const PUMP = { name: 'opcua-pump', text: connector(undefined, ['Pump01'], 'opcua') };

// As the demo gateway reports them, shortened.
const gateway = (tedgeDot?: string, thinEdge?: string, availability?: object) => ({
  c8y_Agent: thinEdge ? { name: 'thin-edge.io', url: 'https://thin-edge.io', version: thinEdge } : undefined,
  c8y_SoftwareList: [
    { name: 'tedge', softwareType: 'apt', url: '', version: '2.1.0' },
    ...(tedgeDot ? [{ name: 'tedge-dot-c', softwareType: 'apt', url: '', version: tedgeDot }] : []),
  ],
  c8y_Availability: availability,
});

describe('service names', () => {
  it('defaults to tedge-dot-<protocol>', () => {
    expect(effectiveServiceName(connector('line-4-pumps'))).toBe('line-4-pumps');
    expect(effectiveServiceName(connector(undefined, [], 'opcua'))).toBe('tedge-dot-opcua');
    expect(effectiveServiceName('not = [toml')).toBeUndefined();
  });

  it('names the other file that runs under a service name', () => {
    expect(serviceNameClash('tedge-dot-modbus-press', [PUMP, PRESS])).toBe('modbus-press');
    expect(serviceNameClash('tedge-dot-opcua', [PUMP, PRESS])).toBe('opcua-pump');
    expect(serviceNameClash('tedge-dot-line2-press', [PUMP, PRESS])).toBeUndefined();
    expect(serviceNameClash(undefined, [PUMP, PRESS])).toBeUndefined();
    expect(serviceNameClash('tedge-dot-modbus-press', [{ name: 'broken', text: 'not = [toml' }])).toBeUndefined();
  });
});

describe('deviceNameClashes', () => {
  it('names each device another file also has, with that file', () => {
    const text = connector('tedge-dot-line2-press', ['press2', 'press3', 'Pump01']);
    expect(deviceNameClashes(text, [PUMP, PRESS])).toEqual([
      { device: 'press2', file: 'modbus-press' },
      { device: 'Pump01', file: 'opcua-pump' },
    ]);
  });

  it('leaves out disabled devices and text that does not parse', () => {
    expect(deviceNameClashes(connector('x', ['press2 (disabled)']), [PRESS])).toEqual([]);
    expect(deviceNameClashes(connector('x', ['press2']), [{ name: 'old', text: connector('y', ['press2 (disabled)']) }])).toEqual([]);
    expect(deviceNameClashes('not = [toml', [PRESS])).toEqual([]);
  });
});

describe('compareVersions', () => {
  it('compares as dpkg does', () => {
    expect(compareVersions('0.0.12', '0.0.13')).toBe(-1);
    expect(compareVersions('0.0.20', '0.0.13')).toBe(1);
    expect(compareVersions('2.1.0', '2.1')).toBe(1);
    expect(compareVersions('2.0.9', '2.1')).toBe(-1);
    expect(compareVersions('2.1.0-1', '2.1.0')).toBe(1);
    expect(compareVersions('1:0.0.1', '2.1.0')).toBe(1);
    expect(compareVersions('0.0.13~rc1', '0.0.13')).toBe(-1);
    expect(compareVersions('1.4.2', '1.4.2')).toBe(0);
  });
});

describe('versions', () => {
  it('reads tedge-dot from the software list and thin-edge.io from the agent', () => {
    expect(tedgeDotVersion(gateway('0.0.20', '2.1.0'))).toBe('0.0.20');
    expect(tedgeDotVersion({ c8y_SoftwareList: [{ name: 'tedge-dot', version: '0.0.9' }] })).toBe('0.0.9');
    expect(tedgeDotVersion({})).toBeUndefined();
    expect(thinEdgeVersion(gateway('0.0.20', '2.0.1'))).toBe('2.0.1');
    expect(thinEdgeVersion(gateway('0.0.20'))).toBe('2.1.0');
  });

  it('warns about old tedge-dot, and old thin-edge.io for a first library', () => {
    expect(versionWarnings(gateway('0.0.12', '2.1.0'))).toEqual(['tedge-dot 0.0.12 applies a changed file only after a restart.']);
    expect(versionWarnings(gateway('0.0.20', '2.0.1'))).toEqual([]);
    expect(versionWarnings(gateway('0.0.20', '2.0.1'), { firstLibraryOfProtocol: true })).toEqual([
      "thin-edge.io 2.0.1 doesn't create a library's folder. Needs 2.1.",
    ]);
    expect(versionWarnings(gateway('0.0.20', '2.1.0'), { firstLibraryOfProtocol: true })).toEqual([]);
    expect(versionWarnings({}, { firstLibraryOfProtocol: true })).toEqual([]);
  });
});

describe('offlineSince', () => {
  it('gives the last message time of an unavailable gateway', () => {
    expect(offlineSince(gateway(undefined, undefined, { lastMessage: '2026-12-12T08:48:16.518Z', status: 'UNAVAILABLE' }))).toBe(
      '2026-12-12T08:48:16.518Z'
    );
    expect(offlineSince(gateway(undefined, undefined, { lastMessage: '2026-12-12T08:48:16.518Z', status: 'AVAILABLE' }))).toBeUndefined();
    expect(offlineSince({})).toBeUndefined();
  });
});
