import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { File } from "node:buffer";
import { Sha256, sha256File } from "../src/sha256.js";

test("incremental SHA-256 matches standard empty and short-input vectors", () => {
  assert.equal(new Sha256().digest(), createHash("sha256").update("").digest("hex"));
  assert.equal(new Sha256().update(new TextEncoder().encode("abc")).digest(),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("incremental SHA-256 matches Node across irregular chunk boundaries", () => {
  const bytes = Buffer.alloc(131_111);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) & 255;
  const hash = new Sha256();
  for (let offset = 0; offset < bytes.length; offset += 997) hash.update(bytes.subarray(offset, offset + 997));
  assert.equal(hash.digest(), createHash("sha256").update(bytes).digest("hex"));
});

test("sha256File reads a file in bounded chunks and reports progress", async () => {
  const bytes = Buffer.alloc(2_000_123, 23);
  const file = new File([bytes], "large-photo.jpg", { type: "image/jpeg" });
  const progress = [];
  const digest = await sha256File(file, 256 * 1024, (done, total) => progress.push([done,total]));
  assert.equal(digest, createHash("sha256").update(bytes).digest("hex"));
  assert.equal(progress.at(-1)[0], bytes.length);
  assert.equal(progress.at(-1)[1], bytes.length);
  assert.ok(progress.length > 1);
});
