import { changeCount, diffLines } from './line-diff';

const FILE = ['[connector]', 'protocol = "opcua"', '', '[[devices]]', 'name = "Pump01"', 'measurement = "flow"', ''].join('\n');

describe('diffLines', () => {
  it('keeps every line of an unchanged file', () => {
    const diff = diffLines(FILE, FILE);
    expect(diff.every(l => l.kind === 'same')).toBe(true);
    expect(diff.map(l => l.text).join('\n')).toBe(FILE);
  });

  it('shows a changed line as removed, then added', () => {
    const after = FILE.replace('measurement = "flow"', 'measurement = "flowRate"');
    expect(diffLines(FILE, after).filter(l => l.kind !== 'same')).toEqual([
      { kind: 'removed', text: 'measurement = "flow"' },
      { kind: 'added', text: 'measurement = "flowRate"' },
    ]);
  });

  it('finds inserted and deleted lines between kept ones', () => {
    expect(diffLines('a\nb\nc', 'a\nx\nb\nc')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'added', text: 'x' },
      { kind: 'same', text: 'b' },
      { kind: 'same', text: 'c' },
    ]);
    expect(diffLines('a\nb\nc\nd', 'a\nc\nd')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'same', text: 'c' },
      { kind: 'same', text: 'd' },
    ]);
    // Common lines in the middle of a changed part are found too.
    expect(diffLines('x\na\ny', 'p\na\nq').map(l => l.kind)).toEqual(['removed', 'added', 'same', 'removed', 'added']);
  });

  it('treats an empty text as having no lines', () => {
    expect(diffLines('', 'a\nb')).toEqual([
      { kind: 'added', text: 'a' },
      { kind: 'added', text: 'b' },
    ]);
    expect(diffLines('a', '')).toEqual([{ kind: 'removed', text: 'a' }]);
    expect(diffLines('', '')).toEqual([]);
  });

  it('sees a final newline as a change', () => {
    expect(diffLines('a', 'a\n')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'added', text: '' },
    ]);
  });

  it('handles large files', () => {
    const before = Array.from({ length: 1900 }, (_, i) => `line ${i}`);
    const after = [...before];
    after[10] = 'changed 10';
    after[1800] = 'changed 1800';
    const diff = diffLines(before.join('\n'), after.join('\n'));
    expect(diff.filter(l => l.kind === 'same')).toHaveLength(1898);
  });

  it('removes and adds a very large changed part as a whole', () => {
    const a = ['x', ...Array.from({ length: 2100 }, (_, i) => `a${i}`)];
    const b = [...Array.from({ length: 2100 }, (_, i) => `b${i}`), 'x'];
    const diff = diffLines(a.join('\n'), b.join('\n'));
    // Without the limit, the common line "x" would be kept.
    expect(diff.some(l => l.kind === 'same')).toBe(false);
    expect(diff.filter(l => l.kind === 'removed')).toHaveLength(2101);
    expect(diff.filter(l => l.kind === 'added')).toHaveLength(2101);
  });
});

describe('changeCount', () => {
  it('is 0 for equal texts', () => {
    expect(changeCount(FILE, FILE)).toBe(0);
    expect(changeCount('', '')).toBe(0);
  });

  it('counts one changed line as one change', () => {
    expect(changeCount(FILE, FILE.replace('"flow"', '"flowRate"'))).toBe(1);
  });

  it('counts separate places', () => {
    const after = FILE.replace('"opcua"', '"modbus"').replace('"flow"', '"flowRate"');
    expect(changeCount(FILE, after)).toBe(2);
  });

  it('counts adjacent changed lines as one change', () => {
    expect(changeCount('a\nb\nc\nd', 'a\nB\nC\nd')).toBe(1);
  });

  it('counts a new file as one change', () => {
    expect(changeCount('', FILE)).toBe(1);
  });
});
