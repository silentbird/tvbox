import assert from 'node:assert/strict';
import test from 'node:test';
import { danmakuIndexAt, DanmakuSprites, orderedDanmaku } from '../src/lib/danmakuCanvas';
import { LiveChatBuffer } from '../src/lib/liveChatBuffer';
import type { LiveDanmakuEvent } from '../src/lib/liveTypes';

test('点播复用有序时间轴，乱序输入不原地修改，跳转不漏掉同一时刻的弹幕', () => {
  const items = [1, 2, 2, 65].map((time, i) => ({ time, text: String(i), color: '#fff', mode: 0 as const }));
  assert.equal(orderedDanmaku(items), items);
  const reversed = items.slice().reverse();
  assert.deepEqual(orderedDanmaku(reversed).map(it => it.time), [1, 2, 2, 65]);
  assert.equal(reversed[0].time, 65);
  assert.equal(danmakuIndexAt(items, 0), 0);
  assert.equal(danmakuIndexAt(items, 2), 1);
  assert.equal(danmakuIndexAt(items, 2, true), 3);
  assert.equal(danmakuIndexAt(items, 4), 3);
  assert.equal(danmakuIndexAt(items, 66), 4);
  assert.equal(danmakuIndexAt([], 1), 0);
});

test('密集弹幕可直接跳过满轨区间，无需逐条测量', () => {
  let reads = 0;
  const items = Array.from({ length: 50_000 }, () => ({
    get time() { reads++; return 2; },
    text: '测试', color: '#fff', mode: 0 as const,
  }));
  assert.equal(danmakuIndexAt(items, 2, true), items.length);
  assert.ok(reads <= 17);
});

test('弹幕绘制缓存只复用已退场画布，超出预算回退，清理时释放像素', () => {
  const owner = {
    createElement() {
      const canvas = { width: 0, height: 0, getContext: () => ({ canvas, clearRect() {}, setTransform() {} }) };
      return canvas;
    },
  } as unknown as Document;
  const sprites = new DanmakuSprites(owner);
  const first = sprites.take(128, 20, 2)!;
  assert.ok(first.canvas.width >= 256 && first.canvas.height >= 40);
  const second = sprites.take(128, 20, 2)!;
  assert.notEqual(first.canvas, second.canvas);
  sprites.release(first.canvas);
  assert.equal(sprites.take(120, 20, 2)?.canvas, first.canvas);
  sprites.release(first.canvas);
  const longer = sprites.take(380, 20, 2)!;
  assert.equal(longer.canvas, first.canvas);
  assert.ok(longer.canvas.width >= 760);
  assert.equal(sprites.take(10000, 20, 2), null);
  let pixels = 0;
  for (let i = 0; i < 200; i++) {
    const ctx = sprites.take(1000, 32, 2);
    if (!ctx) break;
    pixels += ctx.canvas.width * ctx.canvas.height;
  }
  assert.ok(pixels > 0 && pixels <= 4 * 1024 * 1024);
  sprites.clear();
  assert.equal(first.canvas.width, 0);
  assert.equal(second.canvas.width, 0);
});

const chat: LiveDanmakuEvent = {
  type: 'message', platform: 'bilibili', roomId: 'test', receivedAt: 0, text: 'hello',
};

test('直播聊天窗口固定 260 行，同毫秒无 ID 的消息键稳定，速率包含溢出的消息', () => {
  const buffer = new LiveChatBuffer();
  for (let i = 0; i < 260; i++) buffer.push({ ...chat, text: String(i) }, 10_000);
  const first = buffer.snapshot();
  assert.equal(new Set(first.map(row => row.key)).size, 260);
  buffer.push(chat, 11_000);
  assert.equal(buffer.snapshot()[0], first[1]);
  assert.equal(first[0].event.text, '0');
  for (let i = 0; i < 10_000; i++) buffer.push(chat, 12_000);
  assert.equal(buffer.snapshot().length, 260);
  assert.equal(buffer.rate(12_000), 10_261);
  assert.equal(buffer.rate(70_000), 10_001);
  buffer.push(chat, 72_000);
  assert.equal(buffer.rate(72_000), 1);
});

test('直播 SC 重连去重，清屏不回放待提交消息，换房重置统计', () => {
  const buffer = new LiveChatBuffer();
  const sc = { ...chat, type: 'superchat' as const, id: '1' };
  buffer.push(sc, 2000);
  buffer.push(sc, 2000);
  buffer.push({ ...chat, id: '1' }, 2000);
  assert.equal(buffer.snapshot().length, 2);
  buffer.clear();
  assert.deepEqual(buffer.snapshot(), []);
  assert.equal(buffer.rate(2000), 3);
  buffer.push(sc, 3000);
  assert.equal(buffer.snapshot().length, 1);
  buffer.reset();
  assert.equal(buffer.rate(3000), 0);
  assert.deepEqual(buffer.snapshot(), []);
});
