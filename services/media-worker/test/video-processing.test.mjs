import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { buildVideoPosterArgs } from '../dist/video-processing.js';
import { runFfmpeg } from '../dist/process-utils.js';

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${stderr}`)));
  });
}

test('real FFmpeg extracts a valid JPEG poster with the production filter graph', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'momentia-video-poster-'));
  const source = join(directory, 'source.mp4');
  const target = join(directory, 'poster.tmp-test.jpg');
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
  try {
    await run(ffmpeg, [
      '-nostdin', '-y',
      '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=2',
      '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', source,
    ]);
    await runFfmpeg(ffmpeg, buildVideoPosterArgs(source, target), 20_000);
    const metadata = await sharp(target).metadata();
    assert.equal(metadata.format, 'jpeg');
    assert.equal(metadata.width, 320);
    assert.equal(metadata.height, 240);
    assert.ok((await stat(target)).size > 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
