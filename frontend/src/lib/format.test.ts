import { describe, expect, it } from 'vitest';
import { formatTanzaniaTime } from './format';

describe('formatTanzaniaTime', () => {
  it('formats a UTC date in Tanzania time (EAT, UTC+3)', () => {
    expect(formatTanzaniaTime(new Date('2026-11-27T15:45:09.000Z'))).toBe('18:45:09');
  });

  it('handles the day boundary in Tanzania time', () => {
    expect(formatTanzaniaTime(new Date('2026-11-27T21:05:00.000Z'))).toBe('00:05:00');
  });
});
