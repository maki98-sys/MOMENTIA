import test from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { File } from "node:buffer";
import { assertUploadNotRejected, closeSession, signIn, uploadGuestPhoto } from "../src/api.js";

test("uploads a photo in 8 MB parts, retries a transient failure, and completes it", async () => {
  const previous = {
    window: globalThis.window,
    fetch: globalThis.fetch,
    crypto: globalThis.crypto,
    File: globalThis.File
  };
  globalThis.window = {
    MOMENTIA_CONFIG: {
      apiUrl: "https://api.momentia.test/api/v1",
      firebaseApiKey: "test-web-key"
    }
  };
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  globalThis.File = File;

  const calls = [];
  const partAttempts = new Map();
  const uploadId = "123e4567-e89b-42d3-a456-426614174000";
  const mediaAssetId = "123e4567-e89b-42d3-a456-426614174001";
  const json = (value, status = 200) => new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" }
  });

  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    const method = options.method ?? "GET";
    calls.push({ url, method, options });

    if (url.includes("accounts:signInWithPassword")) return json({ idToken: "firebase-id-token" });
    if (url.includes("accounts:lookup")) return json({ users: [{ emailVerified: true }] });
    if (url.endsWith("/auth/sessions") && method === "POST") {
      return json({ accessToken: "momentia-access", refreshToken: "momentia-refresh" });
    }
    if (url.endsWith("/auth/sessions/current") && method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    if (url.endsWith("/media/uploads?limit=100") && method === "GET") return json([]);
    if (url.endsWith("/media/uploads") && method === "POST") {
      return json({ id: uploadId, media_asset_id: mediaAssetId });
    }
    if (url.includes("/media/uploads/" + uploadId + "/parts/")) {
      const partNumber = Number(url.split("/").at(-1));
      const attempts = (partAttempts.get(partNumber) ?? 0) + 1;
      partAttempts.set(partNumber, attempts);
      if (partNumber === 0 && attempts === 1) return json({ message: "Temporary overload" }, 503);
      const bytes = Buffer.from(options.body);
      const checksum = createHash("sha256").update(bytes).digest("hex");
      assert.equal(options.headers["X-Part-SHA256"], checksum);
      return json({ received: true, partNumber });
    }
    if (url.endsWith("/media/uploads/" + uploadId + "/complete") && method === "POST") {
      return json({ state: "uploaded" });
    }
    if (url.endsWith("/media/uploads/" + uploadId) && method === "GET") {
      return json({ state: "uploaded", asset_status: "ready", media_asset_id: mediaAssetId });
    }
    throw new Error("Unexpected request: " + method + " " + url);
  };

  try {
    await signIn("guest@example.test", "correct-horse-battery");
    const bytes = new Uint8Array(8 * 1024 * 1024 + 4);
    bytes.fill(7);
    const file = new File([bytes], "event-photo.jpg", { type: "image/jpeg" });
    const progress = [];
    const result = await uploadGuestPhoto(file, message => progress.push(message));

    assert.equal(result, mediaAssetId);
    assert.equal(partAttempts.get(0), 2);
    assert.equal(partAttempts.get(1), 1);
    const partCalls = calls.filter(call => call.url.includes("/parts/"));
    assert.equal(partCalls.length, 3);
    assert.equal(partCalls.filter(call => call.url.endsWith("/0")).length, 2);
    assert.equal(partCalls.filter(call => call.url.endsWith("/1")).length, 1);
    assert.equal(Buffer.from(partCalls.find(call => call.url.endsWith("/0")).options.body).length, 8 * 1024 * 1024);
    assert.equal(Buffer.from(partCalls.find(call => call.url.endsWith("/1")).options.body).length, 4);
    assert.ok(calls.some(call => call.url.endsWith("/complete")));
    assert.ok(progress.some(message => message.includes("100%")));
  } finally {
    await closeSession().catch(() => undefined);
    globalThis.window = previous.window;
    globalThis.fetch = previous.fetch;
    globalThis.File = previous.File;
    Object.defineProperty(globalThis, "crypto", { value: previous.crypto, configurable: true });
  }
});


test("resumes a matching interrupted upload without retransmitting saved parts", async () => {
  const previous = { window: globalThis.window, fetch: globalThis.fetch, crypto: globalThis.crypto, File: globalThis.File };
  globalThis.window = { MOMENTIA_CONFIG: { apiUrl: "https://api.momentia.test/api/v1", firebaseApiKey: "test-web-key" } };
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  globalThis.File = File;

  const uploadId = "123e4567-e89b-42d3-a456-426614174000";
  const mediaAssetId = "123e4567-e89b-42d3-a456-426614174001";
  const bytes = Buffer.from("interrupted-photo-content");
  const file = new File([bytes], "resume.jpg", { type: "image/jpeg" });
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const partChecksum = checksum;
  const calls = [];
  let detailReads = 0;
  const json = value => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });

  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    const method = options.method ?? "GET";
    calls.push({ url, method });
    if (url.includes("accounts:signInWithPassword")) return json({ idToken: "firebase-id-token" });
    if (url.includes("accounts:lookup")) return json({ users: [{ emailVerified: true }] });
    if (url.endsWith("/auth/sessions") && method === "POST") return json({ accessToken: "momentia-access", refreshToken: "momentia-refresh" });
    if (url.endsWith("/auth/sessions/current") && method === "DELETE") return new Response(null, { status: 204 });
    if (url.endsWith("/media/uploads?limit=100")) return json([{
      id: uploadId, state: "uploading", original_filename: file.name, size_bytes: file.size,
      checksum_sha256: checksum, media_asset_id: mediaAssetId
    }]);
    if (url.endsWith("/media/uploads/" + uploadId) && method === "GET") {
      detailReads += 1;
      if (detailReads === 1) {
        return json({ id: uploadId, state: "uploading", media_asset_id: mediaAssetId, size_bytes: file.size, checksum_sha256: checksum, received_parts: [
          { partNumber: 0, sizeBytes: file.size, checksumSha256: partChecksum }
        ] });
      }
      return json({ state: "uploaded", asset_status: "ready", media_asset_id: mediaAssetId });
    }
    if (url.endsWith("/media/uploads/" + uploadId + "/complete") && method === "POST") return json({ state: "uploaded" });
    if (url.includes("/parts/")) throw new Error("A saved part must not be retransmitted.");
    throw new Error("Unexpected request: " + method + " " + url);
  };

  try {
    await signIn("guest@example.test", "correct-horse-battery");
    const result = await uploadGuestPhoto(file);
    assert.equal(result, mediaAssetId);
    assert.ok(calls.some(call => call.url.endsWith("/media/uploads/" + uploadId)));
    assert.ok(calls.some(call => call.url.endsWith("/complete")));
    assert.equal(calls.some(call => call.url.includes("/parts/")), false);
  } finally {
    await closeSession().catch(() => undefined);
    globalThis.window = previous.window;
    globalThis.fetch = previous.fetch;
    globalThis.File = previous.File;
    Object.defineProperty(globalThis, "crypto", { value: previous.crypto, configurable: true });
  }
});


test("does not create a duplicate when a matching upload is already processing", async () => {
  const previous = { window: globalThis.window, fetch: globalThis.fetch, crypto: globalThis.crypto, File: globalThis.File };
  globalThis.window = { MOMENTIA_CONFIG: { apiUrl: "https://api.momentia.test/api/v1", firebaseApiKey: "test-web-key" } };
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  globalThis.File = File;

  const uploadId = "123e4567-e89b-42d3-a456-426614174000";
  const mediaAssetId = "123e4567-e89b-42d3-a456-426614174001";
  const bytes = Buffer.from("already-uploaded-photo");
  const file = new File([bytes], "processing.jpg", { type: "image/jpeg" });
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const calls = [];
  let statusReads = 0;
  const json = value => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });

  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    const method = options.method ?? "GET";
    calls.push({ url, method });
    if (url.includes("accounts:signInWithPassword")) return json({ idToken: "firebase-id-token" });
    if (url.includes("accounts:lookup")) return json({ users: [{ emailVerified: true }] });
    if (url.endsWith("/auth/sessions") && method === "POST") return json({ accessToken: "momentia-access", refreshToken: "momentia-refresh" });
    if (url.endsWith("/auth/sessions/current") && method === "DELETE") return new Response(null, { status: 204 });
    if (url.endsWith("/media/uploads?limit=100")) return json([{
      id: uploadId, state: "processing", original_filename: file.name, size_bytes: file.size,
      checksum_sha256: checksum, media_asset_id: mediaAssetId
    }]);
    if (url.endsWith("/media/uploads/" + uploadId) && method === "GET") {
      statusReads += 1;
      if (statusReads === 1) return json({ id: uploadId, state: "processing", asset_status: "quarantined", media_asset_id: mediaAssetId, size_bytes: file.size, checksum_sha256: checksum });
      return json({ id: uploadId, state: "completed", asset_status: "ready", media_asset_id: mediaAssetId, size_bytes: file.size, checksum_sha256: checksum });
    }
    if (url.endsWith("/media/uploads") && method === "POST") throw new Error("Must not create a duplicate upload.");
    if (url.endsWith("/complete") || url.includes("/parts/")) throw new Error("Must not upload or complete an already received file.");
    throw new Error("Unexpected request: " + method + " " + url);
  };

  try {
    await signIn("guest@example.test", "correct-horse-battery");
    const result = await uploadGuestPhoto(file);
    assert.equal(result, mediaAssetId);
    assert.equal(calls.some(call => call.url.endsWith("/media/uploads") && call.method === "POST"), false);
    assert.equal(calls.some(call => call.url.endsWith("/complete")), false);
    assert.equal(calls.some(call => call.url.includes("/parts/")), false);
    assert.equal(statusReads, 2);
  } finally {
    await closeSession().catch(() => undefined);
    globalThis.window = previous.window;
    globalThis.fetch = previous.fetch;
    globalThis.File = previous.File;
    Object.defineProperty(globalThis, "crypto", { value: previous.crypto, configurable: true });
  }
});


test("recovers the same content when the selected file has been renamed", async () => {
  const previous = { window: globalThis.window, fetch: globalThis.fetch, crypto: globalThis.crypto, File: globalThis.File };
  globalThis.window = { MOMENTIA_CONFIG: { apiUrl: "https://api.momentia.test/api/v1", firebaseApiKey: "test-web-key" } };
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  globalThis.File = File;
  const uploadId = "123e4567-e89b-42d3-a456-426614174000";
  const mediaAssetId = "123e4567-e89b-42d3-a456-426614174001";
  const bytes = Buffer.from("same-photo-after-device-rename");
  const file = new File([bytes], "renamed-by-phone.jpg", { type: "image/jpeg" });
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const calls = [];
  const json = value => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    const method = options.method ?? "GET";
    calls.push({ url, method });
    if (url.includes("accounts:signInWithPassword")) return json({ idToken: "firebase-id-token" });
    if (url.includes("accounts:lookup")) return json({ users: [{ emailVerified: true }] });
    if (url.endsWith("/auth/sessions") && method === "POST") return json({ accessToken: "momentia-access", refreshToken: "momentia-refresh" });
    if (url.endsWith("/auth/sessions/current") && method === "DELETE") return new Response(null, { status: 204 });
    if (url.endsWith("/media/uploads?limit=100")) return json([{
      id: uploadId, state: "completed", original_filename: "original-name.jpg", size_bytes: file.size,
      checksum_sha256: checksum, media_asset_id: mediaAssetId
    }]);
    if (url.endsWith("/media/uploads/" + uploadId) && method === "GET") {
      return json({ id: uploadId, state: "completed", asset_status: "ready", media_asset_id: mediaAssetId, size_bytes: file.size, checksum_sha256: checksum });
    }
    if (url.endsWith("/media/uploads") && method === "POST") throw new Error("Must reuse the content-matching upload.");
    if (url.endsWith("/complete") || url.includes("/parts/")) throw new Error("Completed upload must not be sent again.");
    throw new Error("Unexpected request: " + method + " " + url);
  };
  try {
    await signIn("guest@example.test", "correct-horse-battery");
    const result = await uploadGuestPhoto(file);
    assert.equal(result, mediaAssetId);
    assert.equal(calls.some(call => call.url.endsWith("/media/uploads") && call.method === "POST"), false);
    assert.equal(calls.some(call => call.url.endsWith("/complete")), false);
    assert.equal(calls.some(call => call.url.includes("/parts/")), false);
  } finally {
    await closeSession().catch(() => undefined);
    globalThis.window = previous.window;
    globalThis.fetch = previous.fetch;
    globalThis.File = previous.File;
    Object.defineProperty(globalThis, "crypto", { value: previous.crypto, configurable: true });
  }
});

test("rejects malformed guest upload part manifests", async () => {
  const { validateReceivedUploadParts } = await import("../src/api.js");
  const valid = { partNumber: 0, sizeBytes: 5, checksumSha256: "a".repeat(64) };
  assert.equal(validateReceivedUploadParts([valid], 2).get(0).sizeBytes, 5);
  assert.throws(() => validateReceivedUploadParts([{ ...valid, partNumber: 2 }], 2));
  assert.throws(() => validateReceivedUploadParts([valid, valid], 2));
  assert.throws(() => validateReceivedUploadParts([{ ...valid, sizeBytes: 0 }], 2));
  assert.throws(() => validateReceivedUploadParts([{ ...valid, checksumSha256: "invalid" }], 2));
  assert.throws(() => validateReceivedUploadParts([], 0));
});


test("rejects a recovered upload whose server checksum or size differs", async () => {
  const { validateRecoveredUploadMetadata } = await import("../src/api.js");
  const expected = { sizeBytes: 123, checksumSha256: "a".repeat(64) };
  const valid = { size_bytes: 123, checksum_sha256: "A".repeat(64) };
  assert.equal(validateRecoveredUploadMetadata(valid, expected), valid);
  assert.throws(() => validateRecoveredUploadMetadata(
    { ...valid, size_bytes: 124 }, expected
  ));
  assert.throws(() => validateRecoveredUploadMetadata(
    { ...valid, checksum_sha256: "b".repeat(64) }, expected
  ));
  assert.throws(() => validateRecoveredUploadMetadata({}, expected));
});


test("stops recovery when the upload detail no longer matches the selected file", async () => {
  const previous = { window: globalThis.window, fetch: globalThis.fetch, crypto: globalThis.crypto, File: globalThis.File };
  globalThis.window = { MOMENTIA_CONFIG: { apiUrl: "https://api.momentia.test/api/v1", firebaseApiKey: "test-web-key" } };
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  globalThis.File = File;

  const uploadId = "123e4567-e89b-42d3-a456-426614174000";
  const mediaAssetId = "123e4567-e89b-42d3-a456-426614174001";
  const bytes = Buffer.from("selected-photo-content");
  const file = new File([bytes], "selected.jpg", { type: "image/jpeg" });
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const calls = [];
  const json = value => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });

  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    const method = options.method ?? "GET";
    calls.push({ url, method });
    if (url.includes("accounts:signInWithPassword")) return json({ idToken: "firebase-id-token" });
    if (url.includes("accounts:lookup")) return json({ users: [{ emailVerified: true }] });
    if (url.endsWith("/auth/sessions") && method === "POST") return json({ accessToken: "momentia-access", refreshToken: "momentia-refresh" });
    if (url.endsWith("/auth/sessions/current") && method === "DELETE") return new Response(null, { status: 204 });
    if (url.endsWith("/media/uploads?limit=100")) return json([{
      id: uploadId, state: "uploading", original_filename: file.name, size_bytes: file.size,
      checksum_sha256: checksum, media_asset_id: mediaAssetId
    }]);
    if (url.endsWith("/media/uploads/" + uploadId) && method === "GET") {
      return json({ id: uploadId, state: "uploading", size_bytes: file.size, checksum_sha256: "b".repeat(64), media_asset_id: mediaAssetId, received_parts: [] });
    }
    throw new Error("Unexpected request: " + method + " " + url);
  };

  try {
    await signIn("guest@example.test", "correct-horse-battery");
    await assert.rejects(uploadGuestPhoto(file), /no coincide con la fotografía seleccionada/);
    assert.equal(calls.some(call => call.url.includes("/parts/")), false);
    assert.equal(calls.some(call => call.url.endsWith("/complete")), false);
    assert.equal(calls.some(call => call.url.endsWith("/media/uploads") && call.method === "POST"), false);
  } finally {
    await closeSession().catch(() => undefined);
    globalThis.window = previous.window;
    globalThis.fetch = previous.fetch;
    globalThis.File = previous.File;
    Object.defineProperty(globalThis, "crypto", { value: previous.crypto, configurable: true });
  }
});


test("treats moderation rejection as terminal even while the asset remains quarantined", () => {
  assert.throws(() => assertUploadNotRejected({ state: "processing", asset_status: "quarantined", moderation_scan_status: "rejected" }), /revisión de seguridad/);
  assert.doesNotThrow(() => assertUploadNotRejected({ state: "processing", asset_status: "quarantined", moderation_scan_status: "pending" }));
});


test("starts a fresh upload when the matching historical asset was deleted", async () => {
  const previous = { window: globalThis.window, fetch: globalThis.fetch, crypto: globalThis.crypto, File: globalThis.File };
  globalThis.window = { MOMENTIA_CONFIG: { apiUrl: "https://api.momentia.test/api/v1", firebaseApiKey: "test-web-key" } };
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  globalThis.File = File;

  const oldUploadId = "123e4567-e89b-42d3-a456-426614174000";
  const newUploadId = "123e4567-e89b-42d3-a456-426614174002";
  const mediaAssetId = "123e4567-e89b-42d3-a456-426614174003";
  const bytes = Buffer.from("photo-to-upload-again");
  const file = new File([bytes], "photo-again.jpg", { type: "image/jpeg" });
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const calls = [];
  const json = value => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });

  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    const method = options.method ?? "GET";
    calls.push({ url, method });
    if (url.includes("accounts:signInWithPassword")) return json({ idToken: "firebase-id-token" });
    if (url.includes("accounts:lookup")) return json({ users: [{ emailVerified: true }] });
    if (url.endsWith("/auth/sessions") && method === "POST") return json({ accessToken: "momentia-access", refreshToken: "momentia-refresh" });
    if (url.endsWith("/auth/sessions/current") && method === "DELETE") return new Response(null, { status: 204 });
    if (url.endsWith("/media/uploads?limit=100")) return json([{
      id: oldUploadId, state: "completed", asset_status: "deleted", original_filename: file.name,
      size_bytes: file.size, checksum_sha256: checksum, media_asset_id: oldUploadId
    }]);
    if (url.endsWith("/media/uploads") && method === "POST") return json({ id: newUploadId, media_asset_id: mediaAssetId });
    if (url.includes("/media/uploads/" + newUploadId + "/parts/0")) return json({ received: true, partNumber: 0 });
    if (url.endsWith("/media/uploads/" + newUploadId + "/complete") && method === "POST") return json({ state: "uploaded" });
    if (url.endsWith("/media/uploads/" + newUploadId) && method === "GET") {
      return json({ id: newUploadId, state: "completed", asset_status: "ready", media_asset_id: mediaAssetId });
    }
    if (url.includes(oldUploadId)) throw new Error("A deleted historical upload must not be recovered.");
    throw new Error("Unexpected request: " + method + " " + url);
  };

  try {
    await signIn("guest@example.test", "correct-horse-battery");
    const result = await uploadGuestPhoto(file);
    assert.equal(result, mediaAssetId);
    assert.equal(calls.filter(call => call.url.endsWith("/media/uploads") && call.method === "POST").length, 1);
    assert.ok(calls.some(call => call.url.includes("/media/uploads/" + newUploadId + "/parts/0")));
    assert.ok(calls.some(call => call.url.endsWith("/media/uploads/" + newUploadId + "/complete")));
    assert.equal(calls.some(call => call.url.endsWith("/media/uploads/" + oldUploadId)), false);
  } finally {
    await closeSession().catch(() => undefined);
    globalThis.window = previous.window;
    globalThis.fetch = previous.fetch;
    globalThis.File = previous.File;
    Object.defineProperty(globalThis, "crypto", { value: previous.crypto, configurable: true });
  }
});


test("starts a new upload if a candidate becomes deleted before its detail is fetched", async () => {
  const previous = { window: globalThis.window, fetch: globalThis.fetch, crypto: globalThis.crypto, File: globalThis.File };
  globalThis.window = { MOMENTIA_CONFIG: { apiUrl: "https://api.momentia.test/api/v1", firebaseApiKey: "test-web-key" } };
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  globalThis.File = File;

  const oldUploadId = "123e4567-e89b-42d3-a456-426614174010";
  const newUploadId = "123e4567-e89b-42d3-a456-426614174011";
  const mediaAssetId = "123e4567-e89b-42d3-a456-426614174012";
  const bytes = Buffer.from("photo-deleted-between-queries");
  const file = new File([bytes], "same-photo.jpg", { type: "image/jpeg" });
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const calls = [];
  const json = value => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });

  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    const method = options.method ?? "GET";
    calls.push({ url, method });
    if (url.includes("accounts:signInWithPassword")) return json({ idToken: "firebase-id-token" });
    if (url.includes("accounts:lookup")) return json({ users: [{ emailVerified: true }] });
    if (url.endsWith("/auth/sessions") && method === "POST") return json({ accessToken: "momentia-access", refreshToken: "momentia-refresh" });
    if (url.endsWith("/auth/sessions/current") && method === "DELETE") return new Response(null, { status: 204 });
    if (url.endsWith("/media/uploads?limit=100")) return json([{
      id: oldUploadId, state: "completed", asset_status: "ready", original_filename: file.name,
      size_bytes: file.size, checksum_sha256: checksum, media_asset_id: oldUploadId
    }]);
    if (url.endsWith("/media/uploads/" + oldUploadId) && method === "GET") {
      return json({ id: oldUploadId, state: "completed", asset_status: "deleted", size_bytes: file.size,
        checksum_sha256: checksum, media_asset_id: oldUploadId });
    }
    if (url.endsWith("/media/uploads") && method === "POST") return json({ id: newUploadId, media_asset_id: mediaAssetId });
    if (url.includes("/media/uploads/" + newUploadId + "/parts/0")) return json({ received: true, partNumber: 0 });
    if (url.endsWith("/media/uploads/" + newUploadId + "/complete") && method === "POST") return json({ state: "uploaded" });
    if (url.endsWith("/media/uploads/" + newUploadId) && method === "GET") {
      return json({ id: newUploadId, state: "completed", asset_status: "ready", media_asset_id: mediaAssetId });
    }
    if (url.includes(oldUploadId)) throw new Error("A terminal upload must not be resumed.");
    throw new Error("Unexpected request: " + method + " " + url);
  };

  try {
    await signIn("guest@example.test", "correct-horse-battery");
    const result = await uploadGuestPhoto(file);
    assert.equal(result, mediaAssetId);
    assert.equal(calls.filter(call => call.url.endsWith("/media/uploads") && call.method === "POST").length, 1);
    assert.ok(calls.some(call => call.url.includes("/media/uploads/" + newUploadId + "/parts/0")));
    assert.ok(calls.some(call => call.url.endsWith("/media/uploads/" + newUploadId + "/complete")));
    assert.equal(calls.some(call => call.url.includes("/media/uploads/" + oldUploadId + "/parts/")), false);
  } finally {
    await closeSession().catch(() => undefined);
    globalThis.window = previous.window;
    globalThis.fetch = previous.fetch;
    globalThis.File = previous.File;
    Object.defineProperty(globalThis, "crypto", { value: previous.crypto, configurable: true });
  }
});
