import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeDouyinScreenChatMessage,
  decodeHuyaMessageBoardPanel,
  normalizeBiliMessage,
  normalizeDouyuItem,
  normalizeHuyaPushEntry,
} from '../server/services/live/danmakuHub.js';
import {
  removeSuperchatsByIds,
  toActiveSuperchatItem,
  upsertSuperchatList,
  type ActiveSuperchatItem,
} from '../src/lib/liveSuperchat';

function pbVarint(v: number): number[] {
  const out: number[] = [];
  let n = v;
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  out.push(n);
  return out;
}

function pbFieldBytes(field: number, bytes: Uint8Array): Uint8Array {
  const tag = pbVarint((field << 3) | 2);
  const len = pbVarint(bytes.length);
  const out = new Uint8Array(tag.length + len.length + bytes.length);
  out.set(tag, 0);
  out.set(len, tag.length);
  out.set(bytes, tag.length + len.length);
  return out;
}

function pbFieldVarint(field: number, val: number): Uint8Array {
  const tag = pbVarint((field << 3) | 0);
  const body = pbVarint(val);
  return Uint8Array.from([...tag, ...body]);
}

function concat(...arrs: Uint8Array[]): Uint8Array {
  const total = arrs.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrs) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

test('B站 SUPER_CHAT_MESSAGE 与 SUPER_CHAT_MESSAGE_DELETE 解析正确', () => {
  const sc = normalizeBiliMessage(
    {
      cmd: 'SUPER_CHAT_MESSAGE',
      data: {
        id: 9527,
        uid: 1001,
        price: 100,
        time: 300,
        message: '主播加油！',
        background_color: '#EDF5FF',
        background_bottom_color: '#E2B52B',
        user_info: { uname: '橘子汽水', face: 'https://i0.hdslb.com/a.jpg' },
      },
    },
    '12345',
  );
  assert.ok(sc);
  assert.equal(sc.type, 'superchat');
  assert.equal(sc.id, '9527');
  assert.equal(sc.price, 100);
  assert.equal(sc.duration, 300);
  assert.equal(sc.user, '橘子汽水');
  assert.equal(sc.scLabel, '醒目留言');

  const del = normalizeBiliMessage(
    {
      cmd: 'SUPER_CHAT_MESSAGE_DELETE',
      data: { ids: [9527, '9528'] },
    },
    '12345',
  );
  assert.ok(del);
  assert.equal(del.type, 'superchat_delete');
  assert.deepEqual(del.deleteIds, ['9527', '9528']);
});

test('斗鱼 comm_chatmsg 醒目留言识别分转元并过滤 0 元通知，支持 ssd 超级弹幕', () => {
  const now = 1_700_000_000_000;
  // 0 元开箱通知应忽略
  const ignored = normalizeDouyuItem(
    { type: 'comm_chatmsg', cprice: '0', cet: '0', txt: '恭喜抽中宝箱' },
    '666',
    '666',
    now,
  );
  assert.equal(ignored, null);

  // 付费醒目留言：cprice=6600 -> ¥66，cet=120 -> 120s
  const paid = normalizeDouyuItem(
    {
      type: 'comm_chatmsg',
      cid: 'dy1',
      nn: '钻粉老哥',
      uid: '88',
      txt: '点一首歌',
      cprice: '6600',
      cet: '120',
    },
    '666',
    '666',
    now,
  );
  assert.ok(paid);
  assert.equal(paid.type, 'superchat');
  assert.equal(paid.price, 66);
  assert.equal(paid.duration, 120);
  assert.equal(paid.scLabel, '醒目留言');

  // 超级弹幕 ssd
  const ssd = normalizeDouyuItem(
    { type: 'ssd', sdid: 's1', nn: '超级观众', content: '全屏加油！' },
    '666',
    '666',
    now,
  );
  assert.ok(ssd);
  assert.equal(ssd.type, 'superchat');
  assert.equal(ssd.scLabel, '超级弹幕');
  assert.equal(ssd.duration, 45);
});

test('抖音飘屏与特权飘屏 protobuf 解析正确', () => {
  const enc = new TextEncoder();
  const userBuf = concat(pbFieldVarint(1, 123456), pbFieldBytes(3, enc.encode('星河漫游')));
  const msgBuf = concat(
    pbFieldBytes(2, userBuf),
    pbFieldBytes(3, enc.encode('这波团战太秀了')),
    pbFieldVarint(4, 5),
  );

  const priv = decodeDouyinScreenChatMessage(msgBuf, true);
  assert.ok(priv);
  assert.equal(priv.user, '星河漫游');
  assert.equal(priv.text, '这波团战太秀了');
  assert.equal(priv.scLabel, '特权飘屏');
  assert.equal(priv.duration, 45);
  assert.ok(priv.priority >= 25);

  const normal = decodeDouyinScreenChatMessage(msgBuf, false);
  assert.ok(normal);
  assert.equal(normal.scLabel, '飘屏');
  assert.equal(normal.duration, 30);
});

test('SC 列表按金额高->低、同金额新->旧排序，支持去重与撤回', () => {
  const now = 1_700_000_000_000;
  let list: ActiveSuperchatItem[] = [];

  const sc30Old = toActiveSuperchatItem({
    type: 'superchat',
    platform: 'bilibili',
    roomId: '1',
    id: 'a',
    user: 'U1',
    text: '30旧',
    price: 30,
    duration: 60,
    receivedAt: now - 5000,
    expiresAt: now + 55_000,
  });
  const sc30New = toActiveSuperchatItem({
    type: 'superchat',
    platform: 'bilibili',
    roomId: '1',
    id: 'b',
    user: 'U2',
    text: '30新',
    price: 30,
    duration: 60,
    receivedAt: now - 1000,
    expiresAt: now + 59_000,
  });
  const sc500 = toActiveSuperchatItem({
    type: 'superchat',
    platform: 'douyu',
    roomId: '2',
    id: 'c',
    user: 'U3',
    text: '500大额',
    price: 500,
    duration: 120,
    receivedAt: now - 8000,
    expiresAt: now + 112_000,
  });
  const scDouyin = toActiveSuperchatItem({
    type: 'superchat',
    platform: 'douyin',
    roomId: '3',
    id: 'd',
    user: 'U4',
    text: '特权飘屏',
    price: 0,
    scPriority: 25,
    scLabel: '特权飘屏',
    duration: 45,
    receivedAt: now,
    expiresAt: now + 45_000,
  });

  list = upsertSuperchatList(list, sc30Old, now);
  list = upsertSuperchatList(list, scDouyin, now);
  list = upsertSuperchatList(list, sc30New, now);
  list = upsertSuperchatList(list, sc500, now);
  // 重复回放去重
  list = upsertSuperchatList(list, sc500, now);

  assert.deepEqual(
    list.map(x => x.id),
    ['c', 'b', 'a', 'd'],
  );

  // 撤回 b
  list = removeSuperchatsByIds(list, 'bilibili', '1', ['b']);
  assert.deepEqual(
    list.map(x => x.id),
    ['c', 'a', 'd'],
  );
});

test('虎牙 GameEventMessageBoardPanel 醒目留言解析真实金额与剩余倒计时，且 1400 弹窗弹幕不伪造无价 SC', () => {
  const now = 1_797_526_869_000;
  const panel = {
    1: [
      {
        0: { 0: 1851975589, 1: '断水且洁西', 2: 'https://huyaimg.msstatic.com/a.jpg' },
        1: '魔哥，什么时候继续玩原神啊',
        2: 10,
        4: 300,
        5: 95,
        8: [['lExpireTime', '1797526964']],
        9: 3697555,
        12: 1000,
      },
      {
        0: { 0: 2002, 1: '上头条观众', 2: '' },
        1: '支持主播！',
        2: 0,
        4: 60,
        5: 58,
        9: 3697556,
        12: 3000, // 仅 iCostPay（分）时自动折算为 30 元
      },
      {
        0: { 0: 2003, 1: '过期观众', 2: '' },
        1: '这条已过期不应出现',
        2: 30,
        4: 300,
        5: 0,
        8: [['lExpireTime', '1797526800']],
        9: 3697557,
      },
    ],
  };

  const events = decodeHuyaMessageBoardPanel(panel, '919191', now);
  assert.equal(events.length, 2);

  // 最新发送的（剩余 58/60 -> 2s 前发送）排在前面
  const newer = events[0];
  assert.equal(newer.type, 'superchat');
  assert.equal(newer.id, 'hy_mb_3697556');
  assert.equal(newer.price, 30);
  assert.equal(newer.duration, 60);
  assert.equal(newer.expiresAt, now + 58_000);
  assert.equal(newer.scLabel, '醒目留言');

  const older = events[1];
  assert.equal(older.id, 'hy_mb_3697555');
  assert.equal(older.user, '断水且洁西');
  assert.equal(older.avatar, 'https://huyaimg.msstatic.com/a.jpg');
  assert.equal(older.price, 10);
  assert.equal(older.duration, 300);
  assert.equal(older.expiresAt, now + 95_000);

  // 构造一个带 iPopupStyle=2 的虎牙 URI 1400 弹幕，确保只作为普通弹幕并触发 SC 刷新，不生成无价格 SC
  const enc = new TextEncoder();
  const userName = enc.encode('月亮猫【十一】');
  const content = enc.encode('抽300吧88不对');
  const payload1400 = Uint8Array.from([
    // tag 0 struct (user): tag 2 string nick
    0x0a, 0x26, userName.length, ...userName, 0x0b,
    // tag 3 string content
    0x36, content.length, ...content,
    // tag 6 struct (tBulletFormat): tag 4 int8 = 2 (iPopupStyle)
    0x6a, 0x40, 0x02, 0x0b,
  ]);
  const res = normalizeHuyaPushEntry(1400, payload1400, '919191', now);
  assert.ok(res.event);
  assert.equal(res.event.type, 'message');
  assert.equal(res.event.user, '月亮猫【十一】');
  assert.equal(res.triggerScRefresh, true);
});
