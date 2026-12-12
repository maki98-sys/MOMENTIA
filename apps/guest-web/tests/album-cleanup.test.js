import assert from "node:assert/strict";
import { test } from "node:test";
import { releaseAlbumObjectUrls } from "../src/album-cleanup.js";

test("releases only blob-backed album image URLs and removes their sources", () => {
  const revoked = [];
  const images = [
    { src: "blob:https://momentia.test/one", removeAttribute(name) { assert.equal(name, "src"); this.src = ""; } },
    { src: "https://cdn.example.test/photo.jpg", removeAttribute() { throw new Error("remote image must remain untouched"); } },
    { src: "blob:https://momentia.test/two", removeAttribute(name) { assert.equal(name, "src"); this.src = ""; } }
  ];
  releaseAlbumObjectUrls({ querySelectorAll: selector => {
    assert.equal(selector, 'img.album-photo[src^="blob:"]');
    return [images[0], images[2]];
  } }, url => revoked.push(url));
  assert.deepEqual(revoked, ["blob:https://momentia.test/one", "blob:https://momentia.test/two"]);
  assert.equal(images[0].src, "");
  assert.equal(images[2].src, "");
  assert.equal(images[1].src, "https://cdn.example.test/photo.jpg");
});
