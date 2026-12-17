'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../../entry/src/main/resources/rawfile/core.js');

/* ---------- 2. 股票搜索联想 ---------- */
test('searchStocks: 代码前缀优先，其次名称包含', () => {
  const pool = [['600487', '亨通光电'], ['002475', '立讯精密'], ['600000', '浦发银行'], ['000725', '京东方A'], ['600488', '天药股份']];
  assert.deepEqual(Core.searchStocks(pool, '6004').map(r => r.code), ['600487', '600488']);
  assert.deepEqual(Core.searchStocks(pool, '亨通').map(r => r.code), ['600487']);
  assert.deepEqual(Core.searchStocks(pool, '  京东方 ').map(r => r.code), ['000725']);
  assert.deepEqual(Core.searchStocks(pool, '475').map(r => r.code), ['002475']);
  assert.deepEqual(Core.searchStocks(pool, '不存在的名字'), []);
  assert.equal(Core.searchStocks(pool, '6', 1).length, 1);
  assert.deepEqual(Core.searchStocks(null, '600'), []);
});

/* ---------- 1. 可配置交易日历 ---------- */
test('validateConfig: calendar 节假日/调休配置通过并保留', () => {
  const cfg = {portfolio: [{code: '600487', name: '亨通光电', shares: 100, cost: 10}], grid: {},
    calendar: {holidays: ['2027-01-01', '2027-02-08'], workdays: ['2027-02-06']}};
  const res = Core.validateConfig(cfg);
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.deepEqual(res.config.calendar, {holidays: ['2027-01-01', '2027-02-08'], workdays: ['2027-02-06']});
  const bad = Core.validateConfig({...cfg, calendar: {holidays: ['bad'], workdays: 'x'}});
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some(e => e.includes('交易日历')));
  const merged = Core.mergeConfig({portfolio: [], grid: {}}, res.config);
  assert.deepEqual(merged.calendar, res.config.calendar);
});

/* ---------- 3. 扫描信号追踪 ---------- */
test('evaluateScanPicks: 计算命中止损/止盈/未了结与各周期收益', () => {
  const history = [{day: '2026-12-01', picks: [
    {code: '600487', name: '亨通光电', buy_price: 40, stop_loss: 38, take_profit: 44},
    {code: '002475', name: '立讯精密', buy_price: 50, stop_loss: 47, take_profit: 55},
    {code: '000725', name: '京东方A', buy_price: 4, stop_loss: 3.8, take_profit: 4.4},
    {code: '600000', name: '浦发银行', buy_price: 10, stop_loss: 9, take_profit: 12},
  ]}];
  const bars = {
    '600487': [{day:'2026-12-01', open:40, high:40.5, low:39, close:40},
      {day:'2026-12-02', open:41, high:42, low:40.5, close:41},
      {day:'2026-12-03', open:42, high:45, low:41.5, close:44},
      {day:'2026-12-04', open:44, high:45, low:43.5, close:44},
      {day:'2026-12-05', open:44, high:44.6, low:43.8, close:44}],
    '002475': [{day:'2026-12-01', open:50, high:50, low:49, close:50},
      {day:'2026-12-02', open:49, high:49.5, low:46.5, close:47}],
    '000725': [{day:'2026-12-01', open:4, high:4, low:4, close:4},
      {day:'2026-12-02', open:4.1, high:4.2, low:4.05, close:4.15}],
  };
  const out = Core.evaluateScanPicks(history, bars);
  assert.equal(out.picks.length, 4);
  const by = Object.fromEntries(out.picks.map(p => [p.code, p]));
  assert.equal(by['600487'].outcome, 'target');
  assert.equal(by['600487'].exitDay, '2026-12-03');
  assert.equal(by['600487'].retPct, 10);
  assert.equal(by['600487'].maxFavorablePct, 12.5);
  assert.equal(by['600487'].horizons['3'], 10);
  assert.equal(by['002475'].outcome, 'stop');
  assert.equal(by['002475'].retPct, -6);
  assert.equal(by['000725'].outcome, 'open');
  assert.equal(by['000725'].horizons['1'], 3.75);
  assert.equal(by['600000'].outcome, 'nodata');
  assert.equal(out.stats.total, 4);
  assert.equal(out.stats.closed, 2);
  assert.equal(out.stats.targets, 1);
  assert.equal(out.stats.stops, 1);
  assert.equal(out.stats.winRate, 0.5);
  assert.equal(out.stats.open, 1);
  assert.equal(out.stats.nodata, 1);
});

/* ---------- 4. 盘前/午盘/收盘简报 ---------- */
test('briefText: 三种简报包含关键信息', () => {
  const data = {day: '2026-12-17', totalValue: 100000, dayPnl: 1234.5, gridProfit: 200, alerts: 3, watchCount: 2, scanPicks: 5};
  const pre = Core.briefText('premarket', data);
  assert.match(pre, /盘前/);
  assert.match(pre, /100,000\.00/);
  assert.match(pre, /2 只自选/);
  const noon = Core.briefText('noon', data);
  assert.match(noon, /午盘/);
  assert.match(noon, /1,234\.50/);
  const close = Core.briefText('close', data);
  assert.match(close, /收盘/);
  assert.match(close, /200\.00/);
  assert.match(close, /5 只/);
  assert.equal(typeof Core.briefText('unknown', data), 'string');
});

/* ---------- 6. 成交截图解析 ---------- */
test('readTradesImage: 识别表头列，解析买卖记录并过滤异常', () => {
  const boxes = [];
  const add = (y, x, value) => boxes.push({x, y, w: .1, h: .02, value});
  ['证券名称', '买卖标志', '成交价格', '成交数量', '成交金额'].forEach((v, i) => add(.1, .1 + i * .15, v));
  add(.2, .1, '亨通光电'); add(.2, .25, '证券买入'); add(.2, .4, '38.50'); add(.2, .55, '1,000'); add(.2, .7, '38,500.00');
  add(.3, .1, '立讯精密'); add(.3, .25, '证券卖出'); add(.3, .4, '48.53'); add(.3, .55, '200'); add(.3, .7, '9,706.00');
  add(.4, .1, '未知股票'); add(.4, .25, '买入'); add(.4, .4, '10.00'); add(.4, .55, '100'); add(.4, .7, '1,000.00');
  add(.5, .1, '京东方A'); add(.5, .25, '卖出'); add(.5, .4, '0.00'); add(.5, .55, '500'); add(.5, .7, '0');
  const parsed = Core.readTradesImage(boxes, [['600487', '亨通光电'], ['002475', '立讯精密'], ['000725', '京东方A']]);
  assert.equal(parsed.rows.length, 2);
  assert.deepEqual(parsed.rows[0], {code: '600487', name: '亨通光电', action: 'BUY', price: 38.5, shares: 1000});
  assert.deepEqual(parsed.rows[1], {code: '002475', name: '立讯精密', action: 'SELL', price: 48.53, shares: 200});
  assert.deepEqual(parsed.skipped.map(s => s.name), ['未知股票', '京东方A']);
  assert.throws(() => Core.readTradesImage(boxes.slice(5), [['600487', '亨通光电']]), /表头/);
});

/* ---------- 7. 技术指标 ---------- */
test('calcIndicators: MA/BOLL/MACD/KDJ/RSI 序列长度与基本性质', () => {
  const bars = [];
  for (let i = 0; i < 60; i++) {
    const close = 10 + Math.sin(i / 4) * 1.5 + i * 0.05;
    bars.push({day: '2026-01-' + String(i + 1).padStart(2, '0'), open: close - .1, high: close + .2, low: close - .2, close, volume: 1000});
  }
  const ind = Core.calcIndicators(bars);
  assert.equal(ind.length, 60);
  for (const key of ['ma5', 'ma20', 'bollMid', 'bollUpper', 'bollLower', 'dif', 'dea', 'hist', 'k', 'd', 'j', 'rsi6', 'rsi12']) {
    assert.equal(ind[59][key] !== undefined, true, key);
  }
  assert.equal(ind[3].ma5, null);
  assert.ok(Number.isFinite(ind[4].ma5));
  assert.ok(ind[59].bollUpper > ind[59].bollMid && ind[59].bollMid > ind[59].bollLower);
  assert.ok(ind[59].k >= 0 && ind[59].k <= 100);
  assert.ok(ind[59].rsi6 >= 0 && ind[59].rsi6 <= 100);
  const rising = Array.from({length: 30}, (_, i) => ({day: String(i), open: i + 1, high: i + 1.1, low: i + .9, close: i + 1, volume: 1}));
  const rind = Core.calcIndicators(rising);
  assert.ok(rind[29].dif > rind[29].dea);
  assert.ok(rind[29].rsi6 > 70);
});

/* ---------- 8. 网格参数历史模拟 ---------- */
test('simulateGrid: 网格配对收益、资金占用与交易次数', () => {
  const cfg = {base_price: 10, step_pct: 5, step_dynamic: false, shares_per_grid: 100, max_buy_grid: 2, max_sell_grid: 2};
  const bars = [
    {day: 'd1', open: 10, high: 10, low: 10, close: 10},
    {day: 'd2', open: 10, high: 10, low: 9.4, close: 9.7},    // 触及 -1 格 9.50 买入
    {day: 'd3', open: 9.7, high: 10.6, low: 9.7, close: 10.6},  // 依次越过 0 格 10.00、+1 格 10.50 卖出
    {day: 'd4', open: 10.6, high: 11.1, low: 10.6, close: 11},  // 越过 +2 格 11.00 卖出
  ];
  const res = Core.simulateGrid(bars, cfg);
  assert.deepEqual(res.trades.map(t => [t.action, t.price]),
    [['BUY', 9.5], ['SELL', 10], ['SELL', 10.5], ['SELL', 11]]);
  assert.ok(Math.abs(res.realized - 50) < 1e-6, '9.50 买入、10.00 卖出的第一对赚 50');
  assert.equal(res.buys, 1);
  assert.equal(res.sells, 3);
  assert.ok(Math.abs(res.maxCapital - 950) < 1e-6);
  assert.equal(res.finalGrid, 2);
  const grid = Core.simulateGrid(bars, {...cfg, shares_per_grid: 200});
  assert.ok(Math.abs(grid.realized - 100) < 1e-6, '每格 200 股配对一次赚 100');
  const twoBuy = Core.simulateGrid([{day:'d1',high:10,low:10,close:10},{day:'d2',high:9.2,low:8.9,close:9.2}], cfg);
  assert.equal(twoBuy.buys, 2, '单根 K 线跌破 9.00 会依次买入 -1、-2 两格');
  assert.equal(twoBuy.sells, 0);
  assert.equal(twoBuy.finalGrid, -2);
  assert.equal(Core.simulateGrid([], cfg).trades.length, 0);
});

/* ---------- 9. 持仓风险概览 ---------- */
test('riskOverview: 集中度、最大回撤与网格占用资金', () => {
  const portfolio = {total_value: 100000, stocks: [
    {code: '600487', shares: 1000, value: 40000},
    {code: '002475', shares: 500, value: 30000},
    {code: '000725', shares: 5000, value: 20000},
    {code: '600000', shares: 100, value: 10000},
  ]};
  const snapshots = [{day: 'd1', total_value: 100}, {day: 'd2', total_value: 120}, {day: 'd3', total_value: 90},
    {day: 'd4', total_value: 95}, {day: 'd5', total_value: 110}];
  const grid = {'600487': {base_price: 38, shares_per_grid: 100, max_buy_grid: 2}, '002475': {base_price: 47, shares_per_grid: 200, max_buy_grid: 1}};
  const res = Core.riskOverview(portfolio, snapshots, grid);
  assert.equal(res.top1Pct, 40);
  assert.equal(res.top3Pct, 90);
  assert.ok(Math.abs(res.maxDrawdownPct - 25) < 1e-6);
  assert.equal(res.gridCapital, 7600 + 9400);
  assert.equal(res.gridCapitalPct, 17);
  assert.equal(Core.riskOverview(null, [], {}).top1Pct, 0);
});

/* ---------- 10. 交易流水导出/月报 ---------- */
test('tradesCsv 与 monthlySummary', () => {
  const trades = [
    {at: '2026-12-17 10:00:00', code: '600487', name: '亨通光电', action: 'SELL', price: 40, shares: 100, fee: 5, realized: 495, note: ''},
    {at: '2026-12-17 11:00:00', code: '600487', name: '亨通光电', action: 'BUY', price: 39, shares: 100, fee: 5, realized: 0, note: '买入'},
    {at: '2026-11-02 10:00:00', code: '002475', name: '立讯精密', action: 'SELL', price: 48, shares: 100, fee: 10, realized: -100, note: ''},
  ];
  const csv = Core.tradesCsv(trades);
  assert.ok(csv.startsWith('﻿'));
  const lines = csv.trim().split('\n');
  assert.equal(lines.length, 4);
  assert.match(lines[0], /时间,代码,名称,方向,价格,股数,成交金额,费用,已实现盈亏,备注/);
  assert.match(lines[1], /2026-12-17 10:00:00,600487,亨通光电,卖出,40,100,4000\.00,5\.00,495\.00/);
  assert.match(lines[2], /买入/);
  assert.equal(Core.tradesCsv([]).trim().split('\n').length, 1);
  const summary = Core.monthlySummary(trades);
  assert.equal(summary.length, 2);
  assert.equal(summary[0].month, '2026-12');
  assert.equal(summary[0].realized, 495);
  assert.equal(summary[0].fees, 10);
  assert.equal(summary[0].sellCount, 1);
  assert.equal(summary[0].winRate, 1);
  assert.equal(summary[1].month, '2026-11');
  assert.equal(summary[1].realized, -100);
  assert.equal(summary[1].winRate, 0);
  const quoted = Core.tradesCsv([{at: '2026-12-17 10:00:00', code: '600487', name: 'A,"B"', action: 'BUY', price: 1, shares: 100, fee: 0, realized: 0, note: 'x,y'}]);
  assert.match(quoted, /"A,""B"""/);
});

/* ---------- 11. 条件提醒增强：有效期 / 回落止盈 / 每日重复 ---------- */
test('evaluateTargets: 过期提醒自动移除，不触发', () => {
  const targets = [{code: '600487', name: '亨通光电', direction: 'up', price: 40, expires: '2026-12-16'},
    {code: '600487', name: '亨通光电', direction: 'down', price: 35, expires: '2026-12-17'}];
  const quotes = {'600487': {price: 41}};
  const res = Core.evaluateTargets(targets, quotes, ['600487'], {day: '2026-12-17'});
  assert.equal(res.messages.length, 0, '已过期的上涨目标即使触达也不提醒');
  assert.equal(res.pending.length, 1);
  assert.equal(res.pending[0].direction, 'down');
  const hit = Core.evaluateTargets(res.pending, {'600487': {price: 34}}, ['600487'], {day: '2026-12-17'});
  assert.equal(hit.messages.length, 1);
  assert.match(hit.messages[0], /下跌目标 35/);
});

test('evaluateTargets: 回落止盈跟踪最高价，从高点回撤触发一次', () => {
  const t = {code: '600487', name: '亨通光电', direction: 'trail', price: 42, pct: 5};
  let st = Core.evaluateTargets([t], {'600487': {price: 43}}, ['600487'], {day: '2026-12-17'}).state;
  assert.equal(st['600487-trail'].peak, 43);
  let res = Core.evaluateTargets([t], {'600487': {price: 45}}, ['600487'], {day: '2026-12-17', state: st});
  assert.equal(res.messages.length, 0);
  assert.equal(res.state['600487-trail'].peak, 45);
  res = Core.evaluateTargets([t], {'600487': {price: 43.5}}, ['600487'], {day: '2026-12-17', state: res.state});
  assert.equal(res.messages.length, 0, '未到 5% 回撤');
  res = Core.evaluateTargets([t], {'600487': {price: 42.6}}, ['600487'], {day: '2026-12-17', state: res.state});
  assert.equal(res.messages.length, 1);
  assert.match(res.messages[0], /回落止盈/);
  assert.equal(res.pending.length, 0);
  const inactive = Core.evaluateTargets([t], {'600487': {price: 41}}, ['600487'], {day: '2026-12-17'});
  assert.equal(inactive.messages.length, 0);
  assert.equal(inactive.state['600487-trail'], undefined, '未到激活价不跟踪');
});

test('evaluateTargets: repeat 提醒触发后保留，次日重新布防', () => {
  const t = {code: '600487', name: '亨通光电', direction: 'up', price: 40, repeat: true};
  const quotes = {'600487': {price: 41}};
  let res = Core.evaluateTargets([t], quotes, ['600487'], {day: '2026-12-17'});
  assert.equal(res.messages.length, 1);
  assert.equal(res.pending.length, 1);
  res = Core.evaluateTargets(res.pending, quotes, ['600487'], {day: '2026-12-17', state: res.state});
  assert.equal(res.messages.length, 0);
  res = Core.evaluateTargets(res.pending, quotes, ['600487'], {day: '2026-12-18', state: res.state});
  assert.equal(res.messages.length, 1);
});
