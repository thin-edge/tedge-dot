/**
 * The measurements an edit renames or removes in Cumulocity, for Install's one confirmation.
 *
 * Cumulocity keeps a measurement series per child device under its fragment and series name. They
 * are resolved as tedge-dot resolves them (doc/measurement-output.md): in grouped output by the
 * runtime, from the point's `meta.measurement`, the device's and `[connector]`'s `measurement`, a
 * split of the point id at `point_separator`, then the defaults (the protocol for the type, the
 * type for the fragment, the point id for the series); in single output by the `ot-measurement`
 * flow, whose parameters live on the gateway, so only the point's `meta.measurement` and the
 * defaults count. A point library is compared on its own points, with that single-output naming.
 *
 * A series counts as changed when the edit leaves no point of the device publishing it. It is
 * renamed when the point that published it, found by its id or else by its address, now
 * publishes another series, and removed otherwise.
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */
import { type Config, parseToml } from '../generated/config-builder';
import { type LibraryCatalog, mergePoint, resolveDevice } from './libraries';
import { type ManagedFile } from './naming';

export interface MeasurementChange {
  /** The child device, by its `[[device]] name`; for a point library, the library's name. */
  device: string;
  /** The series before the edit, as Cumulocity names it: `<fragment>.<series>`. */
  from: string;
  /** The series the same point publishes after the edit; undefined when the series goes away. */
  to?: string;
}

/** The names one level sets; `group` is the deprecated name of the type and the fragment. */
interface Level {
  type: string;
  fragment: string;
  series: string;
}

/** A point of a device and the series it publishes, in Cumulocity's `<fragment>.<series>` form. */
interface PointSeries {
  id: string;
  /** The point's `address`, written with sorted keys, to find a point whose id changed. */
  address: string;
  series: string[];
}

/** The naming settings of a whole file, from `[connector]` in grouped output. */
interface FileNaming {
  protocol: string;
  grouped: boolean;
  connector: Level;
  separator: string;
  includeBoolean: boolean;
  /** `[connector]`'s grouping table, for aggregates. */
  grouping?: Config;
}

const NONE: Level = { type: '', fragment: '', series: '' };

/** Datatypes whose values are text, which never become series. */
const TEXT_TYPES = ['string', 'bytes'];

function isTable(value: unknown): value is Config {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function tables(value: unknown): Config[] {
  return Array.isArray(value) ? value.filter(isTable) : [];
}

function level(table: unknown): Level {
  if (!isTable(table)) {
    return NONE;
  }
  const group = text(table['group']);
  return { type: text(table['type']) || group, fragment: text(table['fragment']) || group, series: text(table['series']) };
}

/** A value written with sorted keys, so two equal tables give the same text. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }
  if (isTable(value)) {
    return `{${Object.keys(value)
      .sort()
      .map(k => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? '';
}

/** Whether readings of `point` can become series at all. */
function measurable(point: Config, device: Config, includeBoolean: boolean): boolean {
  if (point['meta']?.['measurement'] === false) {
    return false;
  }
  const mode = text(point['mode']) || text(device['default_mode']) || 'typed';
  const datatype = text(point['datatype']);
  return mode === 'typed' && !TEXT_TYPES.includes(datatype) && (includeBoolean || datatype !== 'bool');
}

/** A table's grouping policy, `batch` with `group_by` being its deprecated name. */
function groupingOf(table: Config | undefined): Config | undefined {
  const found = table?.['grouping'] ?? table?.['batch'];
  if (!isTable(found)) {
    return undefined;
  }
  const policy: Config = { ...found };
  policy['by'] ??= policy['group_by'];
  // A table that sets aggregate without by chooses "sample" at its own level.
  if (policy['by'] === undefined && policy['aggregate'] !== undefined) {
    policy['by'] = 'sample';
  }
  return policy;
}

/** The aggregates a point publishes under their own series names, `<series>_<aggregate>`. */
function aggregates(naming: FileNaming, device: Config, point: Config): string[] {
  if (!naming.grouped) {
    return [];
  }
  const policy = { ...naming.grouping, ...groupingOf(device), ...groupingOf(point) };
  return policy['by'] === 'sample' && Array.isArray(policy['aggregate']) ? policy['aggregate'].filter((a): a is string => typeof a === 'string') : [];
}

/** The series a point publishes, as the runtime and the `ot-measurement` flow name them. */
function seriesOf(naming: FileNaming, device: Config, point: Config): string[] {
  if (!measurable(point, device, naming.includeBoolean)) {
    return [];
  }
  const id = text(point['id']);
  const levels = [level(point['meta']?.['measurement']), naming.grouped ? level(device['measurement']) : NONE, naming.connector];
  const first = (pick: (l: Level) => string) => levels.map(pick).find(Boolean);
  const sep = naming.separator;
  const at = sep ? id.indexOf(sep) : -1;
  const split = at > 0 && at + sep.length < id.length ? { prefix: id.slice(0, at), suffix: id.slice(at + sep.length) } : undefined;
  const type = first(l => l.type) || split?.prefix || naming.protocol || 'ot';
  const fragment = first(l => l.fragment) || split?.prefix || type;
  const series = first(l => l.series) || split?.suffix || id;
  const names = aggregates(naming, device, point);
  return names.length ? names.map(a => `${fragment}.${series}_${a}`) : [`${fragment}.${series}`];
}

/** The points a device ends up with: what it inherits, patched by its own points, then the rest of its own. */
function devicePoints(device: Config, protocol: string, catalog?: LibraryCatalog): Config[] {
  const own = tables(device['point']);
  if (!catalog) {
    return own;
  }
  const inherited = resolveDevice({ ...device, point: [] }, protocol, catalog).inherited.map(i => i.point);
  const ids = new Set(inherited.map(p => p['id']));
  const patches = new Map(own.filter(p => ids.has(p['id'])).map(p => [p['id'], p]));
  return [
    ...inherited.map(p => (patches.has(p['id']) ? mergePoint(p, patches.get(p['id'])!) : p)),
    ...own.filter(p => !ids.has(p['id'])),
  ];
}

function pointSeries(naming: FileNaming, device: Config, point: Config): PointSeries {
  return {
    id: text(point['id']),
    address: isTable(point['address']) ? canonical(point['address']) : '',
    series: seriesOf(naming, device, point),
  };
}

/** The series of a connector file, per enabled device. */
function connectorSeries(config: Config, catalog?: LibraryCatalog): Map<string, PointSeries[]> {
  const connector = isTable(config['connector']) ? config['connector'] : {};
  const grouped = ['group', 'measurements'].includes(connector['output']);
  const table = grouped && isTable(connector['measurement']) ? connector['measurement'] : {};
  const naming: FileNaming = {
    protocol: text(connector['protocol']),
    grouped,
    connector: level(table),
    separator: text(table['point_separator']),
    includeBoolean: table['include_boolean'] !== false,
    grouping: groupingOf(connector),
  };
  const devices = new Map<string, PointSeries[]>();
  for (const device of tables(config['device'])) {
    const name = text(device['name']);
    // A disabled device publishes nothing.
    if (!name || device['enabled'] === false) {
      continue;
    }
    const points = devicePoints(device, naming.protocol, catalog).map(p => pointSeries(naming, device, p));
    devices.set(name, [...(devices.get(name) ?? []), ...points]);
  }
  return devices;
}

/** The series of a point library's own points, named as in single output. */
function librarySeries(config: Config, name: string): Map<string, PointSeries[]> {
  const library = isTable(config['library']) ? config['library'] : {};
  const naming: FileNaming = { protocol: text(library['protocol']), grouped: false, connector: NONE, separator: '', includeBoolean: true };
  return new Map([[name, tables(config['point']).map(p => pointSeries(naming, {}, p))]]);
}

/** The point after the edit that each point before it became: the same id, or else the only one at its address. */
function matchPoints(before: readonly PointSeries[], after: readonly PointSeries[]): Map<PointSeries, PointSeries> {
  const matched = new Map<PointSeries, PointSeries>();
  const free = new Set(after);
  for (const old of before) {
    const now = old.id ? after.find(p => p.id === old.id && free.has(p)) : undefined;
    if (now) {
      matched.set(old, now);
      free.delete(now);
    }
  }
  const rest = before.filter(p => !matched.has(p) && p.address);
  for (const old of rest) {
    const candidates = [...free].filter(p => p.address === old.address);
    if (candidates.length === 1 && rest.filter(p => p.address === old.address).length === 1) {
      matched.set(old, candidates[0]);
      free.delete(candidates[0]);
    }
  }
  return matched;
}

function compareDevice(device: string, before: readonly PointSeries[], after: readonly PointSeries[]): MeasurementChange[] {
  const remaining = new Set(after.flatMap(p => p.series));
  const matched = matchPoints(before, after);
  const reported = new Set<string>();
  const changes: MeasurementChange[] = [];
  for (const old of before) {
    const now = matched.get(old)?.series ?? [];
    old.series.forEach((from, i) => {
      if (remaining.has(from) || reported.has(from)) {
        return;
      }
      reported.add(from);
      const to = now[i] ?? (now.length === 1 ? now[0] : undefined);
      changes.push(to === undefined ? { device, from } : { device, from, to });
    });
  }
  return changes;
}

/**
 * The series that `after` renames or removes compared with `before`, for a connector file per
 * device (with the points its devices inherit when `catalog` is given) or for a point library.
 * A new file, or text that does not parse, gives none.
 */
export function measurementChanges(
  file: Pick<ManagedFile, 'kind' | 'name'>,
  before: string,
  after: string,
  catalog?: LibraryCatalog
): MeasurementChange[] {
  if (!before.trim()) {
    return [];
  }
  let old: Config;
  let now: Config;
  try {
    old = parseToml(before);
    now = parseToml(after);
  } catch {
    return [];
  }
  const series = (config: Config) => (file.kind === 'library' ? librarySeries(config, file.name) : connectorSeries(config, catalog));
  const was = series(old);
  const is = series(now);
  return [...was].flatMap(([device, points]) => compareDevice(device, points, is.get(device) ?? []));
}
