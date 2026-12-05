import assert from 'node:assert/strict';
import test from 'node:test';
import { requiresMobileSession } from './route-policy';

test('authentication entry points remain accessible without a session', () => {
  for (const route of ['index', 'sign-in', 'sign-up', 'forgot-password']) {
    assert.equal(requiresMobileSession([route]), false, route);
  }
});

test('product routes require a MOMENTIA session', () => {
  for (const route of ['(tabs)', 'compose', 'capture', 'profile', 'space-create', 'event-invite']) {
    assert.equal(requiresMobileSession([route]), true, route);
  }
});

test('an unresolved initial route is not treated as protected', () => {
  assert.equal(requiresMobileSession([]), false);
});
