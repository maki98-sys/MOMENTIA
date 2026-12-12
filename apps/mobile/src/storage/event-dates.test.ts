import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseLocalEventDateTime, validateEventDateRange } from './event-dates';

test('accepts a valid local date and time and returns an ISO timestamp', () => {
  const result = parseLocalEventDateTime('2026-12-31 18:05');
  assert.ok(result);
  assert.equal(new Date(result).getFullYear(), 2026);
  assert.equal(new Date(result).getMonth(), 11);
  assert.equal(new Date(result).getDate(), 31);
  assert.equal(new Date(result).getHours(), 18);
  assert.equal(new Date(result).getMinutes(), 5);
});

test('accepts leap day only in a leap year', () => {
  assert.ok(parseLocalEventDateTime('2028-02-29 12:00'));
  assert.throws(() => parseLocalEventDateTime('2027-02-29 12:00'), /no existe/);
});

test('rejects calendar rollover, invalid hours and unsupported formats', () => {
  assert.throws(() => parseLocalEventDateTime('2026-02-31 18:00'), /no existe/);
  assert.throws(() => parseLocalEventDateTime('2026-12-31 24:00'), /no es válida/);
  assert.throws(() => parseLocalEventDateTime('31/12/2026 18:00'), /Usa fecha y hora válidas/);
});

test('keeps empty event dates optional', () => {
  assert.equal(parseLocalEventDateTime('   '), null);
  assert.deepEqual(validateEventDateRange('', ''), { startsAt: null, endsAt: null });
});

test('rejects an end time equal to or earlier than the start', () => {
  assert.throws(
    () => validateEventDateRange('2026-12-31 18:00', '2026-12-31 18:00'),
    /posterior/,
  );
  assert.throws(
    () => validateEventDateRange('2026-12-31 18:00', '2026-12-31 17:59'),
    /posterior/,
  );
});

test('accepts an end time later than the start', () => {
  const result = validateEventDateRange('2026-12-31 18:00', '2026-12-31 23:00');
  assert.ok(result.startsAt);
  assert.ok(result.endsAt);
  assert.ok(Date.parse(result.endsAt) > Date.parse(result.startsAt));
});

test('supports past historical events rather than imposing a future-only date range', () => {
  assert.ok(parseLocalEventDateTime('1999-12-31 18:00'));
});
