import type { LiveDanmakuEvent } from './liveTypes';

export interface LiveChatRow {
  key: number;
  event: LiveDanmakuEvent;
}

export class LiveChatBuffer {
  private rows: LiveChatRow[] = [];
  private nextKey = 0;
  // 一秒一个桶，刷屏时也只保留最近一分钟的 60 个计数。
  private seconds = new Map<number, number>();

  push(event: LiveDanmakuEvent, now: number) {
    const sec = Math.floor(now / 1000);
    this.seconds.set(sec, (this.seconds.get(sec) ?? 0) + 1);
    if (this.seconds.size > 60) this.seconds.delete(this.seconds.keys().next().value!);
    if (event.type === 'superchat' && event.id &&
        this.rows.some(row => row.event.type === 'superchat' && row.event.id === event.id)) return;
    if (this.rows.length === 260) this.rows.shift();
    this.rows.push({ key: ++this.nextKey, event });
  }

  snapshot() {
    return this.rows.slice();
  }

  rate(now: number) {
    const cutoff = Math.floor(now / 1000) - 60;
    let count = 0;
    for (const [sec, n] of this.seconds) {
      if (sec > cutoff) count += n;
    }
    return count;
  }

  clear() {
    this.rows.length = 0;
  }

  reset() {
    this.clear();
    this.seconds.clear();
  }
}
