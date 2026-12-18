'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../../entry/src/main/resources/rawfile/core.js');

/* 构造分钟级 K 线：按给定收盘价序列，时间从 09:30:00 起每分钟递增。 */
function makeBars(closes) {
  return closes.map((close, i) => {
    const minute = 9 * 60 + 30 + i;
    const day = '2026-12-18 ' + String(Math.floor(minute / 60)).padStart(2, '0') + ':' +
      String(minute % 60).padStart(2, '0') + ':00';
    return {day, open: close, high: +(close + 0.05).toFixed(3), low: +(close - 0.05).toFixed(3), close, volume: 1000};
  });
}

function series(segments) {
  let price = 10;
  const out = [];
  for (const [count, step] of segments) {
    for (let i = 0; i < count; i++) {
      price = +(price + step).toFixed(3);
      out.push(price);
    }
  }
  return out;
}

/* 快速上涨到 12 后回落，再缓慢推高到 12.65：价格新高但 DIF 走低。 */
const TOP_CLOSES = series([[30, 0], [10, 0.2], [8, -0.125], [20, 0.08], [10, -0.1]]);
/* 快速下跌到 8 后反弹，再缓慢创低到 7.55：价格新低但 DIF 抬高。 */
const BOTTOM_CLOSES = series([[30, 0], [10, -0.2], [8, 0.1], [20, -0.06], [10, 0.1]]);
/* 急涨到 12.05 后回落，中间出现一个较低高点 11.75，再缓慢推高到 12.35。 */
const LOWER_HIGH_CLOSES = series([[30, 0], [10, 0.2], [6, -0.1], [6, 0.05], [6, -0.1], [24, 0.05], [10, -0.1]]);

test('calcDivergence: 顶背离——价格创新高而 DIF 走低', () => {
  const bars = makeBars(TOP_CLOSES);
  const res = Core.calcDivergence(bars);
  assert.equal(res.length, 1, JSON.stringify(res));
  const d = res[0];
  assert.equal(d.type, 'top');
  assert.equal(d.label, '顶背离');
  assert.equal(d.from, 39);
  assert.equal(d.to, 67);
  assert.equal(d.fromDay, bars[39].day);
  assert.equal(d.toDay, bars[67].day);
  assert.equal(d.priceFrom, bars[39].high);
  assert.equal(d.priceTo, bars[67].high);
  assert.ok(d.priceTo > d.priceFrom);
  assert.ok(d.difTo < d.difFrom);
  assert.match(d.fromDay, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.ok(!res.some(x => x.type === 'bottom'));
});

test('calcDivergence: 底背离——价格创新低而 DIF 抬高', () => {
  const bars = makeBars(BOTTOM_CLOSES);
  const res = Core.calcDivergence(bars);
  assert.equal(res.length, 1, JSON.stringify(res));
  const d = res[0];
  assert.equal(d.type, 'bottom');
  assert.equal(d.label, '底背离');
  assert.equal(d.from, 39);
  assert.equal(d.to, 67);
  assert.equal(d.priceFrom, bars[39].low);
  assert.equal(d.priceTo, bars[67].low);
  assert.ok(d.priceTo < d.priceFrom);
  assert.ok(d.difTo > d.difFrom);
  assert.ok(!res.some(x => x.type === 'top'));
});

test('calcDivergence: 中间较低高点不覆盖参考高点，背离从真正的高点起算', () => {
  const bars = makeBars(LOWER_HIGH_CLOSES);
  const res = Core.calcDivergence(bars);
  assert.equal(res.length, 1, JSON.stringify(res));
  assert.equal(res[0].type, 'top');
  assert.equal(res[0].from, 39, '参考高点应是 12.05 的第一个峰，而不是 11.75 的次高点');
  assert.equal(res[0].to, 81);
  assert.ok(res[0].priceTo > res[0].priceFrom);
  assert.ok(res[0].difTo < res[0].difFrom);
});

test('calcDivergence: 空数据、数据不足、单调与横盘行情不产生背离', () => {
  assert.deepEqual(Core.calcDivergence([]), []);
  assert.deepEqual(Core.calcDivergence(null), []);
  assert.deepEqual(Core.calcDivergence(undefined), []);
  assert.deepEqual(Core.calcDivergence(makeBars(series([[10, 0.1]]))), []);
  assert.deepEqual(Core.calcDivergence(makeBars(Array.from({length: 60}, (_, i) => 10 + i * 0.1))), []);
  assert.deepEqual(Core.calcDivergence(makeBars(Array.from({length: 60}, (_, i) => 20 - i * 0.1))), []);
  assert.deepEqual(Core.calcDivergence(makeBars(Array.from({length: 60}, () => 10))), []);
});

test('calcDivergence: 无效 K 线被忽略且返回原始下标', () => {
  const bars = makeBars(TOP_CLOSES);
  const dirty = [null, {day: 'bad', open: 1, high: NaN, low: 1, close: 1}, ...bars];
  const res = Core.calcDivergence(dirty);
  assert.equal(res.length, 1, JSON.stringify(res));
  assert.equal(res[0].from, 41);
  assert.equal(res[0].to, 69);
  assert.equal(res[0].fromDay, bars[39].day);
});

test('calcDivergence: 选项 swing / minGap / minIndex 生效', () => {
  const bars = makeBars(TOP_CLOSES);
  assert.equal(Core.calcDivergence(bars, {swing: 2}).length, 1);
  assert.equal(Core.calcDivergence(bars, {swing: 2})[0].from, 39);
  assert.deepEqual(Core.calcDivergence(bars, {minGap: 30}), []);
  assert.deepEqual(Core.calcDivergence(bars, {minIndex: 70}), []);
  assert.equal(Core.calcDivergence(bars, {minIndex: 30}).length, 1);
});
