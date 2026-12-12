import { shortTime, statusLabel, stepLabel } from './labels';

describe('labels', () => {
  const now = new Date('2026-12-12T15:00:00');

  it('shows the time of day for today and the date before', () => {
    expect(shortTime('2026-12-12T09:12:00', now)).toMatch(/09.12/);
    expect(shortTime('2026-12-03T09:12:00', now)).toMatch(/3/);
    expect(shortTime('2026-12-03T09:12:00', now)).not.toMatch(/09.12/);
    expect(shortTime('not a time', now)).toBe('');
  });

  it('names each status in a few words', () => {
    expect(statusLabel({ kind: 'written', time: '2026-12-12T10:33:00' }, false, now)).toMatch(/^Written 10.33/);
    expect(statusLabel({ kind: 'read', time: '2026-12-12T09:12:00' }, false, now)).toMatch(/^Read 09.12/);
    expect(statusLabel({ kind: 'missing' })).toBe('Not on gateway');
    expect(statusLabel({ kind: 'failed', time: '', reason: 'x' })).toBe('Install failed');
  });

  it('names each step by its state', () => {
    expect(stepLabel({ id: 'declare', state: 'skipped' })).toBe('Already declared');
    expect(stepLabel({ id: 'send', state: 'failed' })).toBe('Send failed');
    expect(stepLabel({ id: 'check', state: 'running' })).toBe('Check');
    expect(stepLabel({ id: 'readBack', state: 'done' })).toBe('Read back');
  });
});
