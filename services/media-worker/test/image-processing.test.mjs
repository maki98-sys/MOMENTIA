import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { buildTemporaryVariantStorageKey, buildVariantStorageKey, renderImageVariant } from '../dist/image-processing.js';

test('image variants apply EXIF orientation and strip source metadata', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'momentia-image-test-'));
  const source = join(directory, 'source.jpg');
  const target = join(directory, 'variant.webp');
  try {
    await sharp({
      create: { width: 40, height: 20, channels: 3, background: '#abcdef' },
    }).jpeg().withMetadata({ orientation: 6 }).toFile(source);

    const rendered = await renderImageVariant(source, target, 128, 1_000);
    assert.equal(rendered.width, 20);
    assert.equal(rendered.height, 40);
    const metadata = await sharp(target).metadata();
    assert.equal(metadata.format, 'webp');
    assert.equal(metadata.exif, undefined);
    assert.equal(metadata.iptc, undefined);
    assert.equal(metadata.xmp, undefined);
    assert.equal(metadata.orientation, undefined);
    assert.ok((await readFile(target)).length > 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('image variants reject inputs exceeding the decoded pixel budget', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'momentia-image-limit-'));
  const source = join(directory, 'source.png');
  const target = join(directory, 'variant.webp');
  try {
    await sharp({
      create: { width: 40, height: 20, channels: 3, background: '#abcdef' },
    }).png().toFile(source);
    await assert.rejects(
      renderImageVariant(source, target, 128, 100),
      /pixel|limit|exceed/i,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('variant storage keys are isolated by processing attempt', () => {
  const assetId='22222222-2222-4222-8222-222222222222';
  const jobId='11111111-1111-4111-8111-111111111111';
  const first=buildVariantStorageKey(assetId,'thumbnail',jobId,1);
  const retry=buildVariantStorageKey(assetId,'thumbnail',jobId,2);
  const otherJob=buildVariantStorageKey(assetId,'thumbnail','33333333-3333-4333-8333-333333333333',1);
  assert.notEqual(first,retry);
  assert.notEqual(first,otherJob);
  assert.equal(first,`variants/${assetId}/thumbnail-${jobId}-attempt-1.webp`);
  assert.equal(buildVariantStorageKey(assetId,'video_poster',jobId,1,'jpg').endsWith('.jpg'),true);
  const posterKey=buildVariantStorageKey(assetId,'video_poster',jobId,1,'jpg');
  const temporaryPosterKey=buildTemporaryVariantStorageKey(posterKey,jobId);
  assert.equal(temporaryPosterKey.endsWith('.jpg'),true);
  assert.ok(temporaryPosterKey.includes(`.tmp-${jobId}.`));
  assert.throws(()=>buildTemporaryVariantStorageKey(posterKey,'invalid-job-id'),/identity/);
  assert.throws(()=>buildVariantStorageKey(assetId,'thumbnail',jobId,0),/identity/);
});
