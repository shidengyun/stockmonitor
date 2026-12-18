'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {calcIntradayTurns} = require('../../entry/src/main/resources/rawfile/core.js');

function bars(closes) {
  return closes.map(close => ({open: close, close, high: close + 0.05, low: close - 0.05, volume: 100}));
}

test('单次冲高和探底可独立确认，回放每个时刻与当时可见信号一致', () => {
  const data = bars([100, 101, 103, 102.8, 102, 99, 99.2, 100, 101]);
  const turns = calcIntradayTurns(data);
  assert.deepEqual(turns.map(t => [t.type, t.pivot, t.confirmed, t.price, t.close]), [
    ['top', 2, 4, 103.05, 102], ['bottom', 5, 7, 98.95, 100]
  ]);
  for (let i = 0; i <= data.length; i++) {
    assert.deepEqual(calcIntradayTurns(data.slice(0, i)), turns.filter(t => t.confirmed < i));
  }
  assert.deepEqual(calcIntradayTurns(bars([100, 98, 97, 99])).map(t => t.type), ['bottom']);
});

test('开盘首根可以形成极值，盘中刺穿和零成交不能确认', () => {
  const data = [{open: 100, high: 104, low: 99.9, close: 103, volume: 100},
    {open: 103, high: 103, low: 99, close: 101, volume: 100},
    {open: 99, high: 99, low: 99, close: 99, volume: 0}];
  assert.deepEqual(calcIntradayTurns(data), []);
  assert.deepEqual(calcIntradayTurns(data.concat(bars([98]))).map(t => [t.pivot, t.confirmed]), [[0, 3]]);
});

test('窄幅横盘及单边走势不触发转折', () => {
  for (const closes of [[100, 100.1, 99.95, 100.2, 100], [100, 101, 102, 103], [100, 99, 98, 97]]) {
    assert.deepEqual(calcIntradayTurns(bars(closes)), []);
  }
});

test('监控用收盘分钟线补查网格内转折，按确认时间去重', () => {
  const {gridMinuteReports} = require('../../entry/src/main/resources/rawfile/core.js');
  const day = '2026-12-18 ';
  const time = m => day + '10:' + String(m).padStart(2, '0') + ':00';
  const data = bars([100, 101, 103, 102.8, 102, 99, 99.2, 100]).map((b,i) => ({...b, day: time(i)}));
  const rule = {name:'示例', code:'000001', sellPrice:110, buyPrice:90};
  const scan = (until, after) => gridMinuteReports(data, rule, time(until), time(after), time(0));
  assert.equal(scan(3,0).records.length, 0);
  const first = scan(4,0);
  assert.equal(first.through, time(4));
  assert.match(first.records[0].text, /冲高回落.*10:02.*103.05.*10:04/);
  const next = scan(7,4);
  assert.equal(next.records.length, 1);
  assert.match(next.records[0].text, /探底拉升/);
  assert.equal(scan(7,7).records.length, 0);
});

test('分钟内越格后收回可追溯，启用之前的极值不补发', () => {
  const {gridMinuteReports} = require('../../entry/src/main/resources/rawfile/core.js');
  const day = '2026-12-18 ';
  const data = bars([100,100,100,100]).map((b,i) => ({...b, day: day + '09:3' + (1+i) + ':00'}));
  data[0].high = 101.5;
  data[2].high = 101.4;
  data[3].low = 98.8;
  const rule = {code:'000001', name:'示例', sellPrice:101, buyPrice:99};
  const check = since => gridMinuteReports(data, rule, day+'09:34:00', day+'09:30:00',day+since)
    .records.filter(r => r.text.includes('网格盘中触价'));
  assert.equal(check('09:30:00').length, 3);
  const afterChange = check('09:32:30');
  assert.equal(afterChange.length, 1);
  assert.match(afterChange[0].text, /买格 99.00.*最低 98.80/);
});
