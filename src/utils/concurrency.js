import { ServiceUnavailableError } from './errors.js';

export class ConcurrencyLimiter {
  constructor(maxConcurrent = 10) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.activeCount = 0;
  }

  acquire() {
    if (this.activeCount >= this.maxConcurrent) {
      throw new ServiceUnavailableError(
        'AI service is currently at maximum capacity. Please try again shortly.',
        { maxConcurrent: this.maxConcurrent, activeCount: this.activeCount }
      );
    }
    this.activeCount += 1;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.activeCount = Math.max(0, this.activeCount - 1);
      }
    };
  }

  getStats() {
    return {
      activeCount: this.activeCount,
      maxConcurrent: this.maxConcurrent,
    };
  }
}

export default ConcurrencyLimiter;
