'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../../entry/src/main/resources/rawfile/core.js');

const SINA_QUOTE = 'var hq_str_sh600000="浦发银行,10.350,10.400,10.520,10.580,10.300,10.520,10.530,35552902,371654909.000,103200,10.520,75900,10.510,53500,10.500,71500,10.490,78700,10.480,52100,10.530,52400,10.540,73700,10.550,314100,10.560,283375,10.570,2026-12-17,13:16:44,00,";\n' +
  'var hq_str_sz000725="京东方Ａ,4.380,4.350,4.360,4.390,4.350,4.360,4.370,239198326,1044584853.900,2302900,4.360,9616416,4.350,7352200,4.340,9292500,4.330,7354700,4.320,10009300,4.370,14156700,4.380,19890256,4.390,15905520,4.400,7662900,4.410,2026-12-17,13:16:42,00";\n' +
  'var hq_str_sz000001="平安银行,0.000,0.000,0.000,0.000,0.000,0.000,0.000,0,0.000,2026-12-17,13:16:42,00";';

const TENCENT_QUOTE = 'v_sh600000="1~浦发银行~600000~10.53~10.40~10.35~356242~197443~158776~10.52~1574~10.51~789~10.50~535~10.49~715~10.48~787~10.53~396~10.54~2003~10.55~767~10.56~3133~10.57~2834~~20261217131756~0.13~1.25~10.58~10.30~10.53/356242/372405493~356242~37241~0.11~6.77~~10.58~10.30~2.69~3503.77~3503.77~0.46~11.44~9.36~1.03~-3929~10.45~6.48~7.01~~~-0.15~37165.4909~0.0000~0~   A~GP-A~-12.48~2.43~3.99~6.17~0.50~12.06~8.07~1.64~-1.68~15.60~33305838300~33305838300~-33.91~8.68~33305838300~~~-5.40~-0.28~~CNY~0~___D__F__N~10.58~-9960~";';

const SINA_BARS = '[{"day":"2026-12-16","open":"10.310","high":"10.430","low":"10.240","close":"10.400","volume":"44148206"}]';
const TENCENT_BARS = JSON.stringify({code: 0, msg: '', data: {sh600000: {
  qfqday: [
    ['2026-12-16', '10.310', '10.400', '10.430', '10.240', '441482.000'],
    ['2026-12-17', '10.35', '10.52', '10.58', '10.30', '355529']
  ], qt: {sh600000: ['1', '浦发银行']}
}}});
const TENCENT_BARS_DAY = JSON.stringify({code: 0, data: {sh600000: {
  day: [['2026-12-16', '1.00', '1.10', '1.20', '0.90', '1000']]
}}});
const SINA_CAP = "/*<script>location.href='//sina.com';</script>*/\nvar KKE_ShareAmount_sh600000=([{\"date\":\"2025-10-27\",\"amount\":3330583.83},{\"date\":\"2026-12-03\",\"amount\":3330583.83}]);";

function tencentQuoteWithShares(sharesField) {
  const f = new Array(88).fill('');
  f[0] = '51'; f[1] = '京东方Ａ'; f[2] = '000725'; f[3] = '4.36'; f[4] = '4.35'; f[5] = '4.38';
  f[6] = '2402415'; f[30] = '20261217131642'; f[33] = '4.39'; f[34] = '4.35';
  f[72] = String(sharesField); f[73] = '36724580580';
  return 'v_sz000725="' + f.join('~') + '";';
}

test('parseQuotes: 新浪行情解析并跳过无效报价', () => {
  const {quotes, source} = Core.parseQuotes(SINA_QUOTE);
  assert.equal(source, 'sina');
  assert.deepEqual(Object.keys(quotes).sort(), ['000725', '600000']);
  assert.equal(quotes['600000'].price, 10.52);
  assert.equal(quotes['600000'].previousClose, 10.40);
  assert.equal(quotes['600000'].open, 10.35);
  assert.equal(quotes['600000'].high, 10.58);
  assert.equal(quotes['600000'].low, 10.30);
  assert.equal(quotes['600000'].volume, 35552902);
  assert.equal(quotes['600000'].stamp, '2026-12-17 13:16:44');
  assert.equal(quotes['000725'].price, 4.36);
  assert.equal(quotes['000725'].stamp, '2026-12-17 13:16:42');
  assert.ok(!('000001' in quotes), '价格为 0 的停牌/无效报价应被跳过');
});

test('parseQuotes: 腾讯行情兜底格式（手转股、日期格式化）', () => {
  const {quotes, source} = Core.parseQuotes(TENCENT_QUOTE);
  assert.equal(source, 'tencent');
  const q = quotes['600000'];
  assert.equal(q.name, '浦发银行');
  assert.equal(q.price, 10.53);
  assert.equal(q.previousClose, 10.40);
  assert.equal(q.open, 10.35);
  assert.equal(q.high, 10.58);
  assert.equal(q.low, 10.30);
  assert.equal(q.volume, 35624200);
  assert.equal(q.stamp, '2026-12-17 13:17:56');
});

test('parseQuotes: 无有效数据时返回空与空来源', () => {
  const {quotes, source} = Core.parseQuotes('garbage');
  assert.deepEqual(quotes, {});
  assert.equal(source, '');
});

test('normalizeBars: 新浪数组格式', () => {
  const rows = Core.normalizeBars(SINA_BARS, 'sh600000');
  assert.deepEqual(rows, [{day: '2026-12-16', open: 10.31, high: 10.43, low: 10.24, close: 10.4, volume: 44148206}]);
});

test('normalizeBars: 腾讯 qfqday 格式（成交量手→股）', () => {
  const rows = Core.normalizeBars(TENCENT_BARS, 'sh600000');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {day: '2026-12-16', open: 10.31, high: 10.43, low: 10.24, close: 10.4, volume: 44148200});
  assert.deepEqual(rows[1], {day: '2026-12-17', open: 10.35, high: 10.58, low: 10.3, close: 10.52, volume: 35552900});
});

test('normalizeBars: 腾讯 day 字段兜底，空数据返回空数组', () => {
  assert.equal(Core.normalizeBars(TENCENT_BARS_DAY, 'sh600000').length, 1);
  assert.deepEqual(Core.normalizeBars(JSON.stringify({code: 0, data: {sh600000: {day: []}}}), 'sh600000'), []);
});

test('normalizeCap: 新浪 jsonp 股本历史', () => {
  const rows = Core.normalizeCap(SINA_CAP);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[1], {date: '2026-12-03', amount: 3330583.83});
});

test('normalizeCap: 腾讯行情字段 72（流通股本）转万股', () => {
  const rows = Core.normalizeCap(tencentQuoteWithShares(35176300517));
  assert.equal(rows.length, 1);
  assert.ok(Math.abs(rows[0].amount - 3517630.0517) < 1e-4);
});

test('normalizeCap: 东方财富 f84 对象格式', () => {
  const rows = Core.normalizeCap(JSON.stringify({data: {f84: 33305838300}}));
  assert.equal(rows.length, 1);
  assert.ok(Math.abs(rows[0].amount - 3330583.83) < 1e-4);
});

test('gridPrice 与 strategy.get_grid_price 精度规则一致', () => {
  assert.equal(Core.gridPrice(38.58, 3.706584, 1, '600487'), 40.01);
  assert.equal(Core.gridPrice(38.58, 3.706584, -1, '600487'), 37.15);
  assert.equal(Core.gridPrice(47.26, 2.454507, 2, '002475'), 49.58);
  assert.equal(Core.gridPrice(4.3, 2.093023, 1, '000725'), 4.39);
  assert.equal(Core.gridPrice(4.123, 1.5, 1, '510300'), 4.185);
  assert.equal(Core.symbol('600487'), 'sh600487');
  assert.equal(Core.symbol('000725'), 'sz000725');
  assert.equal(Core.symbol('300476'), 'sz300476');
  assert.equal(Core.symbol('430047'), 'bj430047');
  assert.equal(Core.symbol('830799'), 'bj830799');
  assert.equal(Core.symbol('510300'), 'sh510300');
});

test('applyTrade: 买入摊薄成本，不改动原数组', () => {
  const portfolio = [{code: '600487', name: '亨通光电', shares: 1000, cost: 64.642}];
  const res = Core.applyTrade(portfolio, {code: '600487', action: 'BUY', price: 60, shares: 100});
  assert.equal(res.ok, true);
  assert.equal(res.portfolio[0].shares, 1100);
  assert.equal(res.portfolio[0].cost, 64.22);
  assert.equal(res.realized, 0);
  assert.equal(portfolio[0].shares, 1000, '原数组不应被修改');
});

test('applyTrade: 卖出减少持仓并计算已实现盈亏', () => {
  const portfolio = [{code: '600487', name: '亨通光电', shares: 1000, cost: 64.642}];
  const res = Core.applyTrade(portfolio, {code: '600487', action: 'SELL', price: 70, shares: 400});
  assert.equal(res.ok, true);
  assert.equal(res.portfolio[0].shares, 600);
  assert.equal(res.portfolio[0].cost, 64.642);
  assert.equal(res.realized, 2143.2);
});

test('applyTrade: 卖出超持仓报错；买入新代码自动建仓', () => {
  const portfolio = [{code: '600487', name: '亨通光电', shares: 100, cost: 64.642}];
  const bad = Core.applyTrade(portfolio, {code: '600487', action: 'SELL', price: 70, shares: 200});
  assert.equal(bad.ok, false);
  assert.match(bad.error, /超过持仓/);
  const add = Core.applyTrade(portfolio, {code: '000725', name: '京东方A', action: 'BUY', price: 4.3, shares: 500});
  assert.equal(add.ok, true);
  assert.equal(add.portfolio.length, 2);
  assert.equal(add.portfolio[1].cost, 4.3);
  assert.equal(add.portfolio[1].shares, 500);
  assert.equal(Core.applyTrade(portfolio, {code: '600487', action: 'BUY', price: 10, shares: 1.5}).ok, false);
  assert.equal(Core.applyTrade(portfolio, {code: '600487', action: 'BUY', price: 0, shares: 10}).ok, false);
});

test('validateConfig: 合法配置通过并规整类型', () => {
  const cfg = {portfolio: [{code: '600487', name: '亨通光电', shares: '1000', cost: '64.642'}],
    grid: {'600487': {base_price: '38.58', step_pct: '3.7', shares_per_grid: '100', max_buy_grid: '2', max_sell_grid: '3', step_dynamic: false}},
    halfDays: ['2026-02-16']};
  const res = Core.validateConfig(cfg);
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.config.portfolio[0].shares, 1000);
  assert.equal(res.config.grid['600487'].base_price, 38.58);
  assert.equal(res.config.grid['600487'].max_sell_grid, 3);
  assert.deepEqual(res.config.halfDays, ['2026-02-16']);
});

test('validateConfig: 各类非法输入给出错误', () => {
  assert.equal(Core.validateConfig({portfolio: {}, grid: {}}).ok, false);
  const badCode = Core.validateConfig({portfolio: [{code: '60048', name: 'x', shares: 1, cost: 1}], grid: {}});
  assert.equal(badCode.ok, false);
  assert.ok(badCode.errors.some(e => e.includes('代码')));
  const dup = Core.validateConfig({portfolio: [{code: '600487', name: 'a', shares: 1, cost: 1}, {code: '600487', name: 'b', shares: 1, cost: 1}], grid: {}});
  assert.equal(dup.ok, false);
  const badShare = Core.validateConfig({portfolio: [{code: '600487', name: 'a', shares: -1, cost: 1}], grid: {}});
  assert.equal(badShare.ok, false);
  const fracShare = Core.validateConfig({portfolio: [{code: '600487', name: 'a', shares: 1.5, cost: 1}], grid: {}});
  assert.equal(fracShare.ok, false);
  const badCost = Core.validateConfig({portfolio: [{code: '600487', name: 'a', shares: 1, cost: 0}], grid: {}});
  assert.equal(badCost.ok, false);
  const badGrid = Core.validateConfig({portfolio: [{code: '600487', name: 'a', shares: 1, cost: 1}],
    grid: {'600487': {base_price: 0, step_pct: -1, shares_per_grid: 0, max_buy_grid: -1, max_sell_grid: 1, step_dynamic: false}}});
  assert.equal(badGrid.ok, false);
  assert.ok(badGrid.errors.length >= 4);
  const orphanGrid = Core.validateConfig({portfolio: [{code: '600487', name: 'a', shares: 1, cost: 1}],
    grid: {'000725': {base_price: 4, step_pct: 2, shares_per_grid: 100, max_buy_grid: 1, max_sell_grid: 1, step_dynamic: false}}});
  assert.equal(orphanGrid.ok, false);
});

test('mergeConfig: 覆盖层生效且保留基础 state', () => {
  const base = {portfolio: [{code: '600487', name: '亨通光电', shares: 1000, cost: 64.642}], grid: {'600487': {base_price: 38.58, step_pct: 3.7, shares_per_grid: 100, max_buy_grid: 2, max_sell_grid: 3, step_dynamic: false}}, state: {'600487': {current_grid: 0}}, halfDays: []};
  const same = Core.mergeConfig(base, null);
  assert.deepEqual(same.portfolio, base.portfolio);
  assert.deepEqual(same.halfDays, []);
  const override = {portfolio: [{code: '000725', name: '京东方A', shares: 500, cost: 4.2}], grid: {}, halfDays: ['2026-10-01']};
  const merged = Core.mergeConfig(base, override);
  assert.equal(merged.portfolio[0].code, '000725');
  assert.deepEqual(merged.grid, {});
  assert.deepEqual(merged.halfDays, ['2026-10-01']);
  assert.deepEqual(merged.state, {'600487': {current_grid: 0}});
});

test('evaluateTargets: 仅有效行情触发，未触发保留', () => {
  const targets = [{code: '600487', name: '亨通光电', direction: 'up', price: 40},
    {code: '600487', name: '亨通光电', direction: 'down', price: 30},
    {code: '000725', name: '京东方A', direction: 'up', price: 5}];
  const quotes = {'600487': {price: 40.5}, '000725': {price: 9}};
  const res = Core.evaluateTargets(targets, quotes, ['600487']);
  assert.equal(res.messages.length, 1);
  assert.match(res.messages[0], /上涨目标 40 元/);
  assert.equal(res.pending.length, 2);
});

test('buildRules: 生成后台监控规则（网格上下格、到价、信号）', () => {
  const tick = {
    portfolio: {stocks: [{code: '600487', name: '亨通光电', shares: 1000,
      signal: {buy: 37.0, sl: 35.0, tp: 41.0, signal: '可买入'},
      gridInfo: {current: 0, buy: {level: -1, price: 37.15}, sell: {level: 1, price: 40.01}}}]},
    watch: [{code: '000725', name: '京东方A', price: 4.36, pct: 0.2, signal: {buy: 4.3, sl: 4.0, tp: 4.8, signal: '可买入'}, quote: true}]
  };
  const config = {portfolio: [], grid: {'600487': {shares_per_grid: 100}}};
  const rules = Core.buildRules({tick, config, targets: [{code: '600487', name: '亨通光电', direction: 'up', price: 42}], tradingDay: true, day: '2026-12-17'});
  assert.equal(rules.day, '2026-12-17');
  assert.equal(rules.tradingDay, true);
  assert.deepEqual(rules.grid, [{code: '600487', name: '亨通光电', buyLevel: -1, buyPrice: 37.15, sellLevel: 1, sellPrice: 40.01, shares: 100}]);
  assert.equal(rules.targets.length, 1);
  assert.equal(rules.signals.length, 2);
  assert.equal(rules.signals[0].holding, true);
  assert.equal(rules.signals[1].holding, false);
  assert.equal(rules.signals[1].buy, 4.3);
});

test('computeSnapshot 与 summaryText: 当日盈亏、网格收益、提醒与扫描数', () => {
  const portfolio = {total_value: 100000, total_cost: 90000, total_profit: 10000, total_profit_pct: 11.111,
    stocks: [{code: '600487', shares: 1000, value: 40000, profit: 3000}]};
  const quotes = {'600487': {price: 40, previousClose: 38, stamp: '2026-12-17 15:00:00'}};
  const state = {'600487': {total_profit: 800.5}, '000725': {total_profit: 200}};
  const events = [{at: '2026-12-17 10:00:00', text: 'a'}, {at: '2026-12-17 14:00:00', text: 'b'}, {at: '2026-12-16 10:00:00', text: 'c'}];
  const snap = Core.computeSnapshot({day: '2026-12-17', portfolio, quotes, state, events, scanner: {day: '2026-12-17', picks: [1, 2, 3]}, watch: [1]});
  assert.equal(snap.day, '2026-12-17');
  assert.equal(snap.total_value, 100000);
  assert.equal(snap.total_profit, 10000);
  assert.equal(snap.day_pnl, 2000);
  assert.equal(snap.grid_profit, 1000.5);
  assert.equal(snap.alerts, 2);
  assert.equal(snap.scan_picks, 3);
  const text = Core.summaryText(snap);
  assert.match(text, /12-17 收盘/);
  assert.match(text, /\+10,000\.00 元/);
  assert.match(text, /当日 \+2,000\.00 元/);
  assert.match(text, /网格累计 \+1,000\.50 元/);
  const negative = Core.summaryText({...snap, total_profit: -500, day_pnl: -123.4});
  assert.match(negative, /-500\.00 元/);
  assert.match(negative, /当日 -123\.40 元/);
  assert.equal(Core.computeSnapshot({day: '2026-12-17', portfolio: null}), null);
});

test('scanDiff: 新入选与连续入选天数', () => {
  const history = [
    {day: '2026-12-15', picks: [{code: 'A'}, {code: 'B'}]},
    {day: '2026-12-16', picks: [{code: 'A'}, {code: 'B'}]},
    {day: '2026-12-17', picks: [{code: 'A'}, {code: 'C'}]}
  ];
  const diff = Core.scanDiff(history);
  assert.deepEqual(diff.A, {isNew: false, streak: 3});
  assert.deepEqual(diff.C, {isNew: true, streak: 1});
  assert.equal('B' in diff, false);
  assert.deepEqual(Core.scanDiff([]), {});
});

test('mergePendingGrid: 合并待确认网格提醒并保留原状态', () => {
  const pending = [{id: 'old', at: '2026-12-17 09:31:00', code: '600487', action: 'BUY', grid: -1, price: 37, shares: 100, status: 'pending'}];
  const events = [{code: '002475', name: '立讯精密', action: 'SELL', grid: 1, price: 48.53, shares: 200, target: 48.42, text: '网格卖出'}];
  const merged = Core.mergePendingGrid(pending, events, '2026-12-17 10:00:00');
  assert.equal(merged.length, 2);
  assert.equal(merged[1].code, '002475');
  assert.equal(merged[1].status, 'pending');
  assert.equal(merged[1].at, '2026-12-17 10:00:00');
  assert.ok(merged[1].id);
  assert.equal(Core.mergePendingGrid(pending, [], '2026-12-17 10:00:00').length, 1);
});

test('chunk: 按每批 20 只拆分行情代码', () => {
  const arr = Array.from({length: 45}, (_, i) => i);
  assert.deepEqual(Core.chunk(arr, 20).map(x => x.length), [20, 20, 5]);
  assert.deepEqual(Core.chunk([], 20), []);
});

test('mergePendingGrid: 同一网格事件重复出现不重复入队', () => {
  const first = Core.mergePendingGrid([], [{code: '002475', name: '立讯精密', action: 'SELL', grid: 1, price: 48.53, shares: 200}], '2026-12-17 10:00:00');
  const again = Core.mergePendingGrid(first, [{code: '002475', name: '立讯精密', action: 'SELL', grid: 1, price: 48.6, shares: 200}], '2026-12-17 10:01:00');
  assert.equal(again.length, 1);
  assert.equal(again[0].price, 48.6);
  assert.equal(again[0].status, 'pending');
  const other = Core.mergePendingGrid(again, [{code: '002475', name: '立讯精密', action: 'BUY', grid: 0, price: 47, shares: 200}], '2026-12-17 10:02:00');
  assert.equal(other.length, 2);
});

test('addWatch/removeWatch: 校验代码、去重、移除', () => {
  assert.equal(Core.addWatch([], '1234', 'x').ok, false);
  const added = Core.addWatch([], '000725', '京东方A');
  assert.equal(added.ok, true);
  assert.deepEqual(added.list, [{code: '000725', name: '京东方A'}]);
  assert.equal(Core.addWatch(added.list, '000725', '京东方A').ok, false);
  const named = Core.addWatch(added.list, '600000', '');
  assert.deepEqual(named.list[1], {code: '600000', name: '600000'});
  assert.deepEqual(Core.removeWatch(named.list, '000725'), [{code: '600000', name: '600000'}]);
  const original = [{code: '000725', name: '京东方A'}];
  Core.addWatch(original, '600000', '浦发银行');
  assert.equal(original.length, 1, '原数组不应被修改');
});

test('upsertSnapshot: 同日覆盖、按日排序、保留最近记录', () => {
  const a = Core.upsertSnapshot([], {day: '2026-12-17', total_value: 100});
  assert.equal(a.length, 1);
  const b = Core.upsertSnapshot(a, {day: '2026-12-16', total_value: 90});
  assert.deepEqual(b.map(s => s.day), ['2026-12-16', '2026-12-17']);
  const c = Core.upsertSnapshot(b, {day: '2026-12-17', total_value: 110});
  assert.equal(c.length, 2);
  assert.equal(c[1].total_value, 110);
  assert.equal(Core.upsertSnapshot(null, {day: '2026-12-17'}).length, 1);
  const many = Array.from({length: 130}, (_, i) => ({day: '2026-' + String(i).padStart(4, '0')}));
  assert.equal(Core.upsertSnapshot(many, {day: '2026-9999'}).length, 120);
});

test('recordScanHistory: 同日覆盖、按日排序、裁剪字段与天数', () => {
  const picks = [{code: '600487', name: '亨通光电', buy_price: 37.15, stop_loss: 35, take_profit: 41, tscore: 80, extra: 'x'}, {code: 'bad'}];
  const h1 = Core.recordScanHistory([], '2026-12-17', picks);
  assert.equal(h1.length, 1);
  assert.deepEqual(Object.keys(h1[0].picks[0]).sort(), ['buy_price', 'code', 'name', 'stop_loss', 'take_profit', 'tscore']);
  const h2 = Core.recordScanHistory(h1, '2026-12-16', []);
  assert.deepEqual(h2.map(h => h.day), ['2026-12-16', '2026-12-17']);
  const h3 = Core.recordScanHistory(h2, '2026-12-17', [{code: '000725', name: '京东方A'}]);
  assert.equal(h3.length, 2);
  assert.equal(h3[1].picks[0].code, '000725');
  const many = Array.from({length: 35}, (_, i) => ({day: '2026-01-' + String(i + 1).padStart(2, '0'), picks: []}));
  assert.equal(Core.recordScanHistory(many, '2026-02-01', [], 30).length, 30);
});

test('buildBackup/parseBackup: 导出后可原样导入', () => {
  const state = {
    configOverride: {portfolio: [{code: '600487', name: '亨通光电', shares: 900, cost: 64.2}], grid: {}, halfDays: []},
    watch: [{code: '000725', name: '京东方A'}],
    targets: [{code: '600487', name: '亨通光电', direction: 'up', price: 42}],
    trades: [{at: '2026-12-17 10:00:00', code: '600487', name: '亨通光电', action: 'SELL', price: 40, shares: 100, realized: 100, note: ''}],
    snapshots: [{day: '2026-12-17', total_value: 100000}],
    scanHistory: [{day: '2026-12-17', picks: []}],
    pendingGrid: [{code: '600487', name: '亨通光电', action: 'BUY', grid: -1, price: 37, shares: 100}],
    state: {'600487': {current_grid: -1, trades: []}},
    pctState: {day: '2026-12-17', base: {'600487': 40}, notified: {'600487': 1}},
    events: [{at: '2026-12-17 10:00:00', text: 'x'}],
    scanner: {day: '2026-12-17', index: 10, picks: []},
    quotes: {'600487': {price: 40}},
    portfolio: {total_value: 1}
  };
  const backup = Core.buildBackup(state);
  assert.equal(backup.app, 'stock-monitor');
  assert.ok(!('quotes' in backup) && !('portfolio' in backup), '不导出缓存的行情与估值');
  const res = Core.parseBackup(JSON.stringify(backup));
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.deepEqual(res.data.configOverride, state.configOverride);
  assert.deepEqual(res.data.watch, state.watch);
  assert.deepEqual(res.data.targets, state.targets);
  assert.deepEqual(res.data.trades, state.trades);
  assert.deepEqual(res.data.snapshots, state.snapshots);
  assert.deepEqual(res.data.pendingGrid, state.pendingGrid);
  assert.deepEqual(res.data.state, state.state);
  assert.deepEqual(res.data.pctState, state.pctState);
  assert.deepEqual(res.data.scanner, state.scanner);
});

test('parseBackup: 非法输入给出错误，过滤无效条目', () => {
  assert.equal(Core.parseBackup('not json').ok, false);
  assert.equal(Core.parseBackup('[]').ok, false);
  assert.equal(Core.parseBackup('{"foo":1}').ok, false);
  const badCfg = Core.parseBackup(JSON.stringify({watch: [], configOverride: {portfolio: [{code: 'x', name: '', shares: -1, cost: 0}], grid: {}}}));
  assert.equal(badCfg.ok, false);
  assert.ok(badCfg.errors.some(e => e.includes('配置无效')));
  const mixed = Core.parseBackup(JSON.stringify({watch: [{code: '000725', name: '京东方A'}, {code: 'bad'}, 'x'],
    targets: [{code: '600487', direction: 'up', price: '42'}, {code: '600487', direction: 'sideways', price: 1}],
    trades: 'oops'}));
  assert.equal(mixed.ok, false);
  assert.ok(mixed.errors.some(e => e.includes('trades')));
  assert.deepEqual(mixed.data.watch, [{code: '000725', name: '京东方A'}]);
  assert.deepEqual(mixed.data.targets, [{code: '600487', name: '600487', direction: 'up', price: 42}]);
});

test('截图只取持仓与成本，过滤港币、重复和无法匹配的股票', () => {
  const row = (y, name, shares, cost) => [[.1,name],[.51,shares],[.71,cost]]
    .map(([x,value])=>({x,y,h:.02,value}));
  const header = row(.1,'市值','持仓/可用','成本/现价');
  const names = [['000725','京东方Ａ'], ['688981','中芯国际']];
  const records = [...header, ...row(.2,'京东方 A','2,000','7.846'), ...row(.22,'8680.00','1000','4.340'),
    ...row(.3,'中芯国际','500','HK$56.804'), ...row(.4,'识别有误','100','1.50')];
  const parsed = Core.readHoldingsImage(records,names);
  assert.deepEqual(parsed.rows,[{code:'000725',name:'京东方A',shares:2000,cost:7.846,available:1000}]);
  assert.deepEqual(parsed.skipped.map(r=>r.name),['中芯国际','识别有误']);
  assert.equal(Core.readHoldingsImage([...records,...row(.5,'京东方A','200','7.00')],names).rows.length,0);
  assert.throws(()=>Core.readHoldingsImage(records.slice(3),names),/表头/);
});

test('成交按当日可卖余额和实际费用入账，旧余额需重新核对', () => {
  const day = '2026-12-17';
  const initial = [{code:'600487',name:'亨通光电',shares:1000,cost:20,available:400,availableDay:day}];
  const order = {day,code:'600487',action:'SELL',shares:250,price:25,fee:5};
  const fill = Core.applyTrade(initial,order);
  assert.equal(fill.row.available,150);
  assert.equal(fill.realized,1245);
  assert.equal(Core.applyTrade(fill.portfolio,order).ok,false);
  assert.equal(Core.applyTrade(initial,{...order,day:'2026-12-18'}).ok,false);
  const buy = Core.applyTrade(fill.portfolio,{...order,action:'BUY'});
  assert.equal(buy.row.available,150);
  assert.equal(buy.row.shares,1000);
  assert.equal(buy.row.cost,21.255);
  assert.equal(Core.applyTrade([], {...order,action:'BUY'}).row.available,0);
  assert.equal(Core.applyTrade(initial,{...order,fee:-1}).ok,false);
  assert.equal(Core.validateConfig({portfolio:fill.portfolio,grid:{}}).config.portfolio[0].available,150);
});

test('盈亏按日初持仓、买卖差额与费用核对，计入清仓，标记缺失和不平', () => {
  const day='2026-12-17', at=day+' 10:00:00';
  const rows=[{code:'A',shares:110}];
  const quotes={A:{stamp:at,price:12,previousClose:10},B:{stamp:at,price:21,previousClose:20}};
  const fills=[{at,code:'A',shares:20,price:11,action:'BUY',fee:2},{at,code:'A',shares:10,price:13,action:'SELL',fee:1},
    {at,code:'B',shares:50,price:22,action:'SELL',fee:4}];
  const r=Core.dailyAttribution(day,rows,quotes,fills,{A:100,B:50});
  assert.equal(r.total,323);
  assert.deepEqual(r.rows.map(r=>r.pnl),[227,96]);
  assert.equal(r.inferred,false);
  assert.equal(Core.dailyAttribution(day,rows,quotes,fills).inferred,true);
  assert.equal(Core.dailyAttribution(day,rows,quotes,fills,{A:101,B:50}).missing.length,1);
  assert.equal(Core.dailyAttribution(day,rows,{},fills).rows.length,0);
});


test('港股提醒区分交易时段、过期报价和港元，跨前后台保存峰值', () => {
  const code='00981', quote={price:51,stamp:'2026-12-18 15:45:00'};
  const at = s=>Date.parse('2026-12-18T'+s+'+08:00');
  assert.equal(Core.liveHkQuote(quote,at('15:45:10')),true);
  assert.equal(Core.liveHkQuote(quote,at('15:55:00')),false);
  assert.equal(Core.liveHkQuote({...quote,stamp:'2026-12-18 12:15:00'},at('12:15:10')),false);
  const initial=JSON.stringify({targets:[{code,name:'中芯',direction:'trail',price:50,pct:2}],state:{}});
  const high=Core.stepHkTargets(initial,code,quote,'2026-12-18');
  const low=Core.stepHkTargets(high.book,code,{price:49},'2026-12-18');
  assert.match(low.messages[0], /港元.*港元回撤/);
  assert.equal(JSON.parse(low.book).targets.length,0);
  assert.equal(Core.addWatch([],code,'中芯').ok,true);
});


test('港股配置保留五位代码，背景网格越线逐次更新且同价不重报', () => {
  const holding = {code:'00981',name:'中芯',shares:500,cost:51};
  const input = {portfolio:[],grid:{},hkPortfolio:[holding]};
  const checked = Core.validateConfig(input);
  assert.equal(checked.ok,true);
  assert.deepEqual(Core.mergeConfig({},checked.config).hkPortfolio,[holding]);
  const cfg={base_price:50,step_pct:2,shares_per_grid:100,max_buy_grid:2,max_sell_grid:2};
  const start=JSON.stringify({targets:[],state:{},grids:{'00981':{cfg,name:holding.name}}});
  const tick=(book,price)=>Core.stepHkTargets(book,'00981',{price},'2026-12-18');
  const init=tick(start,50), up=tick(init.book,51), steady=tick(up.book,51), down=tick(steady.book,50);
  assert.deepEqual(init.messages,[]);
  assert.match(up.messages[0],/网格卖出.*51 港元/);
  assert.deepEqual(steady.messages,[]);
  assert.match(down.messages[0],/网格买入.*50 港元/);
  const backup=Core.buildBackup({configOverride:input,hkGrids:{'00981':cfg}});
  assert.deepEqual(Core.parseBackup(JSON.stringify(backup)).data.hkGrids,{'00981':cfg});
});

test('港股默认网格在首笔报价校准，切换前后台继续同一格，关闭后可备份', () => {
  const initial = JSON.stringify({targets:[],grids:{'00981':{name:'中芯国际',shares:500}}});
  const tick = (book,price) => Core.stepHkTargets(book,'00981',{price},'2026-12-18');
  const first = tick(initial,50);
  assert.deepEqual(first.messages,[]);
  assert.equal(first.rule.buyPrice,48.5);
  assert.equal(first.rule.sellPrice,51.5);
  const next = tick(first.book,51.5);
  assert.match(next.messages[0],/网格卖出/);
  assert.equal(next.rule.buyPrice,50);
  const grid = JSON.parse(next.book).grids['00981'];
  assert.equal(Core.updateHkGrid(grid,{price:51.5},'中芯国际','00981'),'');
  assert.match(Core.updateHkGrid(grid,{price:50},'中芯国际','00981'),/网格买入/);
  const off = Core.parseBackup(JSON.stringify(Core.buildBackup({hkGrids:{'00981':null}})));
  assert.equal(off.ok,true);
  assert.equal(off.data.hkGrids['00981'],null);
});
