import { parseToml } from '../generated/config-builder';
import { LibraryCatalog } from './libraries';
import { measurementChanges } from './measurement-changes';

const PUMP = { kind: 'connector' as const, name: 'opcua-pump' };

/** An OPC UA connector file with one device, Pump01, holding `points`. */
function opcua(points: string, connector = '', device = ''): string {
  return `[connector]
protocol = "opcua"
service_name = "tedge-dot-opcua-pump"
${connector}

[[device]]
name = "Pump01"
protocol_address = { endpoint = "opc.tcp://127.0.0.1:4840/" }
${device}
${points}`;
}

const point = (id: string, node: string, extra = '') => `
  [[device.point]]
  id = "${id}"
  datatype = "float64"
  address = { node_id = "ns=2;s=${node}" }
  ${extra}
`;

const FLOW = point('flow', 'Pump01.Flow');
const PRESSURE = point('pressure', 'Pump01.Pressure');

describe('measurementChanges', () => {
  it('names a point whose id changed at the same address as renamed', () => {
    expect(measurementChanges(PUMP, opcua(FLOW + PRESSURE), opcua(point('flowRate', 'Pump01.Flow') + PRESSURE))).toEqual([
      { device: 'Pump01', from: 'opcua.flow', to: 'opcua.flowRate' },
    ]);
  });

  it('names a series renamed in the point meta', () => {
    const after = point('flow', 'Pump01.Flow', 'meta = { measurement = { series = "flowRate", fragment = "c8y_Flow" } }');
    expect(measurementChanges(PUMP, opcua(FLOW), opcua(after))).toEqual([{ device: 'Pump01', from: 'opcua.flow', to: 'c8y_Flow.flowRate' }]);
  });

  it('names removed points, devices and points that stop publishing', () => {
    expect(measurementChanges(PUMP, opcua(FLOW + PRESSURE), opcua(FLOW))).toEqual([{ device: 'Pump01', from: 'opcua.pressure' }]);
    expect(measurementChanges(PUMP, opcua(FLOW), opcua(FLOW, '', 'enabled = false'))).toEqual([{ device: 'Pump01', from: 'opcua.flow' }]);
    const removed = measurementChanges(PUMP, opcua(FLOW), '[connector]\nprotocol = "opcua"\n');
    expect(removed).toEqual([{ device: 'Pump01', from: 'opcua.flow' }]);
    for (const extra of ['meta = { measurement = false }', 'mode = "raw"']) {
      expect(measurementChanges(PUMP, opcua(FLOW), opcua(point('flow', 'Pump01.Flow', extra)))).toEqual([{ device: 'Pump01', from: 'opcua.flow' }]);
    }
  });

  it('names nothing for unchanged, added or swapped points, a new file or text that does not parse', () => {
    expect(measurementChanges(PUMP, opcua(FLOW), opcua(FLOW + PRESSURE))).toEqual([]);
    expect(measurementChanges(PUMP, opcua(FLOW + PRESSURE), opcua(point('pressure', 'Pump01.Flow') + point('flow', 'Pump01.Pressure')))).toEqual([]);
    expect(measurementChanges(PUMP, '', opcua(FLOW))).toEqual([]);
    expect(measurementChanges(PUMP, opcua(FLOW), 'not = [toml')).toEqual([]);
  });

  it('leaves text points out, and booleans when grouped output excludes them', () => {
    const text = point('label', 'Pump01.Label').replace('float64', 'string');
    expect(measurementChanges(PUMP, opcua(FLOW + text), opcua(FLOW))).toEqual([]);
    const running = point('running', 'Pump01.Running').replace('float64', 'bool');
    const grouped = 'output = "group"';
    expect(
      measurementChanges(PUMP, opcua(running, grouped), opcua(running, `${grouped}\nmeasurement = { include_boolean = false }`))
    ).toEqual([{ device: 'Pump01', from: 'opcua.running' }]);
  });

  it('applies the connector and device naming only in grouped output', () => {
    const before = opcua(FLOW, 'output = "group"\nmeasurement = { type = "c8y_Sensor" }');
    const after = opcua(FLOW, 'output = "group"\nmeasurement = { type = "Pump" }');
    expect(measurementChanges(PUMP, before, after)).toEqual([{ device: 'Pump01', from: 'c8y_Sensor.flow', to: 'Pump.flow' }]);
    // In single output the ot-measurement flow names them, with its own parameters.
    expect(measurementChanges(PUMP, opcua(FLOW, 'measurement = { type = "c8y_Sensor" }'), opcua(FLOW, 'measurement = { type = "Pump" }'))).toEqual([]);
    const device = opcua(FLOW, 'output = "group"', 'measurement = { fragment = "c8y_Pump" }');
    expect(measurementChanges(PUMP, opcua(FLOW, 'output = "group"'), device)).toEqual([{ device: 'Pump01', from: 'opcua.flow', to: 'c8y_Pump.flow' }]);
  });

  it('splits point ids at the point separator in grouped output', () => {
    const battery = point('c8y_Battery.level', 'Pump01.Battery');
    const before = opcua(battery, 'output = "group"\nmeasurement = { type = "Combined", point_separator = "." }');
    const after = opcua(battery, 'output = "group"\nmeasurement = { type = "Combined" }');
    expect(measurementChanges(PUMP, before, after)).toEqual([{ device: 'Pump01', from: 'c8y_Battery.level', to: 'Combined.c8y_Battery.level' }]);
  });

  it('follows aggregates published under their own series names', () => {
    const grouped = 'output = "group"\ngrouping = { by = "sample", every = "1s" }';
    const both = point('flow', 'Pump01.Flow', 'grouping = { aggregate = ["mean", "max"] }');
    const mean = point('flow', 'Pump01.Flow', 'grouping = { aggregate = "mean" }');
    expect(measurementChanges(PUMP, opcua(both, grouped), opcua(mean, grouped))).toEqual([
      { device: 'Pump01', from: 'opcua.flow_mean', to: 'opcua.flow' },
      { device: 'Pump01', from: 'opcua.flow_max', to: 'opcua.flow' },
    ]);
  });

  describe('with point libraries', () => {
    const LIBRARY = `[library]
protocol = "modbus"

[[point]]
id = "boiler_temp"
datatype = "float32"
address = { table = "holding", address = 7, count = 2 }
`;
    const catalog = new LibraryCatalog([{ protocol: 'modbus', name: 'acme-meter', source: 'repository', config: parseToml(LIBRARY) }]);
    const modbus = (points = '') => `[connector]
protocol = "modbus"

[[device]]
name = "plc1"
protocol_address = { transport = "tcp", host = "10.0.0.5", port = 502, unit_id = 1 }
points_from = ["acme-meter"]
${points}`;
    const patch = `
  [[device.point]]
  id = "boiler_temp"
  meta = { measurement = { series = "boiler" } }
`;

    it('compares the points a device inherits when a catalog is given', () => {
      const file = { kind: 'connector' as const, name: 'modbus-press' };
      expect(measurementChanges(file, modbus(), modbus(patch), catalog)).toEqual([{ device: 'plc1', from: 'modbus.boiler_temp', to: 'modbus.boiler' }]);
      expect(measurementChanges(file, modbus(), modbus().replace('points_from = ["acme-meter"]', ''), catalog)).toEqual([
        { device: 'plc1', from: 'modbus.boiler_temp' },
      ]);
      // Without the catalog only the device's own points count.
      expect(measurementChanges(file, modbus(), modbus().replace('points_from = ["acme-meter"]', ''))).toEqual([]);
    });

    it('compares a library on its own points, under its name', () => {
      const library = { kind: 'library' as const, name: 'acme-meter' };
      expect(measurementChanges(library, LIBRARY, LIBRARY.replace('boiler_temp', 'boiler'))).toEqual([
        { device: 'acme-meter', from: 'modbus.boiler_temp', to: 'modbus.boiler' },
      ]);
    });
  });
});
