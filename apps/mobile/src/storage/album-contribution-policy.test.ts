import test from 'node:test';
import assert from 'node:assert/strict';
import { canContributeToAlbum } from './album-contribution-policy';

test('active members and guests can contribute to member-visible albums', () => {
  assert.equal(canContributeToAlbum('member', 'members'), true);
  assert.equal(canContributeToAlbum('guest', 'members'), true);
  assert.equal(canContributeToAlbum('owner', 'members'), true);
});

test('only moderators can contribute to admin-only albums', () => {
  assert.equal(canContributeToAlbum('guest', 'admins'), false);
  assert.equal(canContributeToAlbum('member', 'admins'), false);
  assert.equal(canContributeToAlbum('owner', 'admins'), true);
  assert.equal(canContributeToAlbum('admin', 'admins'), true);
  assert.equal(canContributeToAlbum('moderator', 'admins'), true);
});

test('users without an active membership cannot contribute', () => {
  assert.equal(canContributeToAlbum('', 'members'), false);
  assert.equal(canContributeToAlbum(null, 'members'), false);
  assert.equal(canContributeToAlbum(undefined, 'admins'), false);
});
