import { checkFile } from './file-checks';
import { LibraryCatalog } from './libraries';

const PUMP = (refs: string) => `[connector]
protocol     = "opcua"
service_name = "tedge-dot-opcua-pump"

[[device]]
name             = "Pump01"
protocol_address = { endpoint = "opc.tcp://127.0.0.1:4840/" }
points_from      = ${refs}

  [[device.point]]
  id       = "flow"
  mode     = "typed"
  datatype = "float64"
  address  = { node_id = "ns=2;s=Pump01.Flow" }
`;

const LIBRARY = `[library]
protocol = "modbus"

[[point]]
id = "energy"
`;

const catalog = new LibraryCatalog([{ protocol: 'opcua', name: 'pump-base', source: 'repository' }]);

describe('checkFile', () => {
  it('accepts a known library reference', () => {
    const r = checkFile('connector', PUMP('["pump-base"]'), { catalog });
    expect(r.fields).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it('makes an unknown library a problem on the editor page', () => {
    const r = checkFile('connector', PUMP('["acme-v2"]'), { catalog });
    expect(r.fields.map(f => f.message)).toEqual(['no opcua point library is named "acme-v2"']);
    expect(r.warnings).toEqual([]);
  });

  it('makes an unknown library a warning on the tab, but keeps a path a problem', () => {
    const r = checkFile('connector', PUMP('["acme-v2", "/opt/libs/x.toml"]'), { catalog, unknownLibrariesAsWarnings: true });
    expect(r.warnings.map(f => f.message)).toEqual(['no opcua point library is named "acme-v2"']);
    expect(r.fields.map(f => f.message)).toEqual(['"/opt/libs/x.toml" is a path; reference a point library by its name']);
  });

  it('knows a library the gateway manages', () => {
    const withGateway = catalog.with([{ protocol: 'opcua', name: 'acme-v2', source: 'gateway' }]);
    expect(checkFile('connector', PUMP('["acme-v2"]'), { catalog: withGateway }).fields).toEqual([]);
  });

  it('does not check references without a catalog', () => {
    expect(checkFile('connector', PUMP('["acme-v2"]')).fields).toEqual([]);
  });

  it("keeps a library's fixed protocol", () => {
    expect(checkFile('library', LIBRARY, { protocol: 'modbus' }).fields).toEqual([]);
    expect(checkFile('library', LIBRARY, { protocol: 'opcua' }).fields.map(f => f.path)).toEqual(['/library/protocol']);
  });

  it('reports a syntax error', () => {
    const r = checkFile('connector', '[connector', { catalog });
    expect(r.syntax).toBeDefined();
    expect(r.warnings).toEqual([]);
  });
});

describe('LibraryCatalog.with', () => {
  it("lets a gateway's library shadow the repository's and a packaged one", () => {
    const base = new LibraryCatalog([
      { protocol: 'modbus', name: 'meter', source: 'packaged' },
      { protocol: 'modbus', name: 'meter', source: 'repository' },
    ]);
    expect(base.get('modbus', 'meter')?.source).toBe('repository');
    expect(base.with([{ protocol: 'modbus', name: 'meter', source: 'gateway' }]).get('modbus', 'meter')?.source).toBe('gateway');
  });
});
