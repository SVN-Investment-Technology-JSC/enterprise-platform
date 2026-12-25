/** Giới hạn số việc chạy cùng lúc trong một tiến trình; hết chỗ thì từ chối ngay, không xếp hàng. */
export class ConcurrencyGate {
  private running = 0;

  constructor(readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error('ConcurrencyGate cần giới hạn là số nguyên dương.');
  }

  get active(): number {
    return this.running;
  }

  tryAcquire(): boolean {
    if (this.running >= this.limit) return false;
    this.running += 1;
    return true;
  }

  release(): void {
    if (this.running > 0) this.running -= 1;
  }
}
