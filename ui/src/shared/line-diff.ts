/**
 * Line differences between two versions of a file: the device tab counts a file's unsent changes
 * with them. The longest common subsequence of the lines decides, after the common start and end
 * are set aside; connector files are small, so a plain table is fast enough.
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */

export interface DiffLine {
  kind: 'same' | 'removed' | 'added';
  text: string;
}

/** Beyond this many table cells, the changed part counts as removed and added as a whole. */
const MAX_CELLS = 4_000_000;

/** The lines of `text`; an empty text has none, and a final newline leaves an empty last line. */
function lines(text: string): string[] {
  return text === '' ? [] : text.split('\n');
}

const same = (text: string): DiffLine => ({ kind: 'same', text });
const removed = (text: string): DiffLine => ({ kind: 'removed', text });
const added = (text: string): DiffLine => ({ kind: 'added', text });

/** The lines of `before` and `after`, each kept, removed or added; removed lines come first. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = lines(before);
  const b = lines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start++;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  return [
    ...a.slice(0, start).map(same),
    ...changedPart(a.slice(start, endA), b.slice(start, endB)),
    ...a.slice(endA).map(same),
  ];
}

/** The difference of two runs of lines that start and end differently. */
function changedPart(a: readonly string[], b: readonly string[]): DiffLine[] {
  const n = a.length;
  const m = b.length;
  if (!n || !m || (n + 1) * (m + 1) > MAX_CELLS) {
    return [...a.map(removed), ...b.map(added)];
  }
  // common[i * w + j]: the length of the longest common subsequence of a[i..] and b[j..].
  const w = m + 1;
  const common = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      common[i * w + j] =
        a[i] === b[j] ? common[(i + 1) * w + j + 1] + 1 : Math.max(common[(i + 1) * w + j], common[i * w + j + 1]);
    }
  }
  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      result.push(same(a[i++]));
      j++;
    } else if (common[(i + 1) * w + j] >= common[i * w + j + 1]) {
      result.push(removed(a[i++]));
    } else {
      result.push(added(b[j++]));
    }
  }
  while (i < n) {
    result.push(removed(a[i++]));
  }
  while (j < m) {
    result.push(added(b[j++]));
  }
  return result;
}

/** The number of places where `after` differs from `before`: runs of changed lines; 0 when equal. */
export function changeCount(before: string, after: string): number {
  if (before === after) {
    return 0;
  }
  let count = 0;
  let inChange = false;
  for (const line of diffLines(before, after)) {
    const changed = line.kind !== 'same';
    if (changed && !inChange) {
      count++;
    }
    inChange = changed;
  }
  return count;
}
