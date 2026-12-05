import test from "node:test";
import assert from "node:assert/strict";
import { extractInviteToken } from "../src/invite.js";

const token = "A".repeat(43);

test("extracts a token from the event invite path", () => {
  assert.equal(extractInviteToken({ pathname: `/event-invite/${token}`, search: "" }), token);
});

test("extracts a token from the query string", () => {
  assert.equal(extractInviteToken({ pathname: "/", search: `?token=${token}` }), token);
});

test("rejects malformed and missing tokens", () => {
  assert.equal(extractInviteToken({ pathname: "/event-invite/short", search: "" }), null);
  assert.equal(extractInviteToken({ pathname: "/", search: "" }), null);
  assert.equal(extractInviteToken({ pathname: `/event-invite/${token}extra`, search: "" }), null);
});