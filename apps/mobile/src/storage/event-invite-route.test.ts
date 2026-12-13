import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldAutoRedeemRouteToken } from './event-invite-route';

test('a valid route token is automatically submitted once', () => {
  const token = 'a'.repeat(43);
  assert.equal(shouldAutoRedeemRouteToken(null, token), true);
  assert.equal(shouldAutoRedeemRouteToken(token, token), false);
});

test('scan route and missing route token are not auto-submitted', () => {
  assert.equal(shouldAutoRedeemRouteToken(null, 'scan'), false);
  assert.equal(shouldAutoRedeemRouteToken(null, undefined), false);
});

test('a different deep-link token can be submitted after navigation', () => {
  assert.equal(shouldAutoRedeemRouteToken('a'.repeat(43), 'b'.repeat(43)), true);
});
