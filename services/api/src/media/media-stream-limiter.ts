import { HttpException, HttpStatus } from '@nestjs/common';

export class MediaStreamLimiter {
  private active = 0;

  constructor(private readonly maxConcurrent: number) {
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
      throw new Error('Media stream concurrency limit must be a positive integer.');
    }
  }

  acquire(): () => void {
    if (this.active >= this.maxConcurrent) {
      throw new HttpException('Media delivery is at capacity. Retry shortly.', HttpStatus.TOO_MANY_REQUESTS);
    }
    this.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
    };
  }
}
