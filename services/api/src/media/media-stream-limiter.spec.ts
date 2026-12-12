import { HttpException } from '@nestjs/common';
import { MediaStreamLimiter } from './media-stream-limiter';

describe('MediaStreamLimiter', () => {
  it('bounds active streams and returns HTTP 429 when capacity is exhausted', () => {
    const limiter = new MediaStreamLimiter(2);
    const releaseFirst = limiter.acquire();
    const releaseSecond = limiter.acquire();
    try {
      expect(() => limiter.acquire()).toThrow(HttpException);
      try {
        limiter.acquire();
        throw new Error('Expected media stream capacity rejection.');
      } catch (error) {
        expect(error).toMatchObject({ status: 429 });
      }
    } finally {
      releaseFirst();
      releaseSecond();
    }
    expect(() => limiter.acquire()).not.toThrow();
  });

  it('releases a permit idempotently', () => {
    const limiter = new MediaStreamLimiter(1);
    const release = limiter.acquire();
    release();
    release();
    expect(() => limiter.acquire()).not.toThrow();
  });
});
