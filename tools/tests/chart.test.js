'use strict';
/* chart.js 冒烟测试：用最小 DOM/Canvas 桩验证 K 线加载、指标绘制与网格模拟不抛错并产出内容。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const RAW = path.join(__dirname, '../../entry/src/main/resources/rawfile');

function makeElement(id) {
  return {
    id, innerHTML: '', textContent: '', value: '', checked: false, hidden: false, disabled: false, open: false,
    dataset: {}, style: {}, clientWidth: 320, clientHeight: 170, width: 0, height: 0, valueAsNumber: NaN,
    addEventListener() {}, removeEventListener() {},
    querySelectorAll() { return []; },
    showModal() { this.open = true; }, close() { this.open = false; },
    getContext() { return new Proxy({}, {get: (t, k) => (k in t ? t[k] : () => {})}); },
    getBoundingClientRect() { return {left: 0, top: 0, width: 320, height: 170}; }
  };
}

test('chart.js 指标与网格模拟冒烟', async () => {
  const elements = new Map();
  const listed = id => { if (!elements.has(id)) elements.set(id, makeElement(id)); return elements.get(id); };
  const handlers = {};
  const bars = [];
  let price = 10;
  for (let i = 0; i < 80; i++) {
    const day = new Date(Date.UTC(2026, 5, 1 + i)).toISOString().slice(0, 10);
    price = price + Math.sin(i / 4) * 0.3 + 0.02;
    const open = price - 0.1, close = price + 0.05;
    bars.push({day, open: +open.toFixed(2), close: +close.toFixed(2), high: +(price + 0.25).toFixed(2), low: +(price - 0.25).toFixed(2), volume: 100000});
  }
  const context = {
    console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    JSON, Math, Date, Number, String, Object, Array, Set, Map, Promise, Error, RegExp, isFinite, parseFloat, parseInt,
    saved: {portfolio: {stocks: [{code: '002475', name: '立讯精密', shares: 100, cost: 10}]}, quotes: {}},
    config: {grid: {'002475': {base_price: 10, step_pct: 3, shares_per_grid: 100, max_buy_grid: 2, max_sell_grid: 2}}},
    request: async p => JSON.stringify(p.includes('history') ? bars : []),
    symbol: code => 'sz' + code, cnDay: () => '2026-12-17', cnTime: () => '10:00:00',
    money: n => Number(n).toFixed(2), escapeHtml: s => String(s), renderTargets: () => {},
    StockApp: {isWatched: () => false},
    document: {
      getElementById: listed,
      activeElement: null,
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); }
    },
    addEventListener() {}
  };
  context.$ = listed;
  context.window = context;
  context.globalThis = context;
  context.StockCore = undefined;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(RAW, 'core.js'), 'utf8'), context, {filename: 'core.js'});
  context.Core = context.StockCore;
  vm.runInContext(fs.readFileSync(path.join(RAW, 'chart.js'), 'utf8'), context, {filename: 'chart.js'});

  listed('chart-indicator').value = 'MACD';
  for (const fn of handlers.click || []) fn({target: {closest: () => ({dataset: {stock: '002475'}})}});
  await new Promise(r => setTimeout(r, 20));
  listed('chart-kind').value = '0';
  listed('chart-kind').onchange();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(listed('stock-detail').open, true);
  assert.match(listed('chart-status').textContent, /共 60 个交易日/);
  assert.equal(listed('chart-body').hidden, false);
  assert.equal(listed('indicator').hidden, false);
  assert.match(listed('bar-data').innerHTML, /收盘/);

  listed('chart-indicator').value = 'BOLL';
  listed('chart-indicator').onchange();
  assert.equal(listed('indicator').hidden, true);

  listed('sim-base').valueAsNumber = 10;
  listed('sim-step').valueAsNumber = 3;
  listed('sim-shares').valueAsNumber = 100;
  listed('sim-buy').valueAsNumber = 2;
  listed('sim-sell').valueAsNumber = 2;
  listed('run-sim').onclick();
  assert.match(listed('sim-status').textContent, /共 \d+ 笔/);
  assert.match(listed('sim-result').innerHTML, /配对收益/);

  listed('sim-step').valueAsNumber = NaN;
  listed('run-sim').onclick();
  assert.match(listed('sim-status').textContent, /请填写有效/);
});

test('chart.js 分钟 K 线显示指标副图与背离标记', async () => {
  const elements = new Map();
  const listed = id => { if (!elements.has(id)) elements.set(id, makeElement(id)); return elements.get(id); };
  const handlers = {};
  let price = 10;
  const closes = [];
  for (const [count, step] of [[30, 0], [10, 0.2], [8, -0.125], [20, 0.08], [10, -0.1]]) {
    for (let i = 0; i < count; i++) { price = +(price + step).toFixed(3); closes.push(price); }
  }
  const minuteBars = closes.map((close, i) => {
    const minute = 9 * 60 + 30 + i;
    return {day: '2026-12-18 ' + String(Math.floor(minute / 60)).padStart(2, '0') + ':' +
      String(minute % 60).padStart(2, '0') + ':00', open: close, high: +(close + 0.05).toFixed(3),
      low: +(close - 0.05).toFixed(3), close, volume: 1000};
  });
  const prevDayBars = closes.map((close, i) => {
    const minute = 9 * 60 + 30 + i;
    return {day: '2026-12-17 ' + String(Math.floor(minute / 60)).padStart(2, '0') + ':' +
      String(minute % 60).padStart(2, '0') + ':00', open: close, high: +(close + 0.05).toFixed(3),
      low: +(close - 0.05).toFixed(3), close, volume: 1000};
  });
  const flatToday = Array.from({length: 60}, (_, i) => {
    const minute = 9 * 60 + 30 + i;
    return {day: '2026-12-18 ' + String(Math.floor(minute / 60)).padStart(2, '0') + ':' +
      String(minute % 60).padStart(2, '0') + ':00', open: 10, high: 10.05, low: 9.95, close: 10, volume: 1000};
  });
  const flatPrevDay = closes.map((_, i) => {
    const minute = 9 * 60 + 30 + i;
    return {day: '2026-12-17 ' + String(Math.floor(minute / 60)).padStart(2, '0') + ':' +
      String(minute % 60).padStart(2, '0') + ':00', open: 10, high: 10.05, low: 9.95, close: 10, volume: 1000};
  });
  let minuteData = flatPrevDay.concat(minuteBars);
  /* 15 分钟：前一日 16 根横盘预热，当日 16 根走出早盘高点 12.05、午后更高点 12.25 而 DIF 走低。 */
  const times15 = ['09:45', '10:00', '10:15', '10:30', '10:45', '11:00', '11:15', '11:30',
    '13:15', '13:30', '13:45', '14:00', '14:15', '14:30', '14:45', '15:00'];
  const bar15 = (day, close, i) => ({day: day + ' ' + times15[i] + ':00', open: close,
    high: +(close + 0.05).toFixed(3), low: +(close - 0.05).toFixed(3), close, volume: 1000});
  const prev15 = times15.map((_, i) => bar15('2026-12-17', 10, i));
  const today15Closes = [10.5, 11, 11.5, 12, 11.7, 11.4, 11.1, 10.8, 10.5, 10.2, 10.7, 11.2, 11.7, 12.2, 11.9, 11.6];
  const minute15Data = prev15.concat(today15Closes.map((close, i) => bar15('2026-12-18', close, i)));
  const context = {
    console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    JSON, Math, Date, Number, String, Object, Array, Set, Map, Promise, Error, RegExp, isFinite, parseFloat, parseInt,
    saved: {portfolio: {stocks: [{code: '002475', name: '立讯精密', shares: 100, cost: 10}]}, quotes: {}},
    config: {grid: {}},
    request: async p => JSON.stringify(p.includes('minute15') ? minute15Data : p.includes('minute5') ? minuteData : []),
    symbol: code => 'sz' + code, cnDay: () => '2026-12-18', cnTime: () => '15:00:00',
    money: n => Number(n).toFixed(2), escapeHtml: s => String(s), renderTargets: () => {},
    StockApp: {isWatched: () => false},
    document: {
      getElementById: listed,
      activeElement: null,
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); }
    },
    addEventListener() {}
  };
  context.$ = listed;
  context.window = context;
  context.globalThis = context;
  context.StockCore = undefined;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(RAW, 'core.js'), 'utf8'), context, {filename: 'core.js'});
  context.Core = context.StockCore;
  vm.runInContext(fs.readFileSync(path.join(RAW, 'chart.js'), 'utf8'), context, {filename: 'chart.js'});

  listed('chart-indicator').value = 'MACD';
  for (const fn of handlers.click || []) fn({target: {closest: () => ({dataset: {stock: '002475'}})}});
  await new Promise(r => setTimeout(r, 20));
  listed('chart-kind').value = '5';
  listed('chart-kind').onchange();
  await new Promise(r => setTimeout(r, 20));

  assert.equal(listed('chart-body').hidden, false);
  assert.equal(listed('indicator').hidden, false, '分钟模式也显示 MACD 副图');
  assert.match(listed('chart-status').textContent, /5 分钟 K 线 · 共 78 根/, '只展示当日 K 线');
  assert.match(listed('chart-status').textContent, /最近顶背离 12-18 10:09 → 12-18 10:37/);

  for (let i = 0; i < 10; i++) listed('prev-bar').onclick();
  assert.match(listed('bar-data').innerHTML, /<dt>背离<\/dt><dd>顶背离（起点 12-18 10:09）<\/dd>/);

  minuteData = prevDayBars.concat(flatToday);
  listed('chart-kind').onchange();
  await new Promise(r => setTimeout(r, 20));
  assert.match(listed('chart-status').textContent, /5 分钟 K 线 · 共 60 根/);
  assert.doesNotMatch(listed('chart-status').textContent, /背离/, '前一日背离不计入当日分钟背离');

  listed('chart-kind').value = '15';
  listed('chart-kind').onchange();
  await new Promise(r => setTimeout(r, 20));
  assert.match(listed('chart-status').textContent, /15 分钟 K 线 · 共 16 根/);
  assert.match(listed('chart-status').textContent, /最近顶背离 12-18 10:30 → 12-18 14:30/);
  assert.match(listed('chart-status').textContent, /同一极值顶背离 15:00 确认/);
  assert.match(listed('chart-status').textContent, /15:00 确认/);
  assert.match(listed('bar-data').innerHTML, /确认背离/);
  listed('prev-bar').onclick();
  listed('prev-bar').onclick();
  assert.match(listed('bar-data').innerHTML, /<dt>背离<\/dt><dd>顶背离（起点 12-18 10:30）<\/dd>/);

  // 14:45 的收盘价可以确认回落；该根还在形成时，即使报价已经越界也不能出信号。
  context.cnTime = () => '14:44:59';
  listed('chart-kind').onchange();
  await new Promise(r => setTimeout(r, 20));
  assert.doesNotMatch(listed('chart-status').textContent, /14:45 收盘确认|最近顶背离/);
  context.cnTime = () => '14:45:00';
  listed('chart-kind').onchange();
  await new Promise(r => setTimeout(r, 20));
  assert.match(listed('chart-status').textContent, /冲高回落 14:30 12.25 → 14:45 收盘确认 11.90/);
  assert.doesNotMatch(listed('chart-status').textContent, /最近顶背离/);

  listed('chart-kind').value = '0';
  listed('chart-kind').onchange();
  await new Promise(r => setTimeout(r, 20));
  assert.match(listed('chart-status').textContent, /K 线加载失败/);
});

test('chart.js 查看 K 线时可切换持仓的其他股票', async () => {
  const elements = new Map();
  const listed = id => { if (!elements.has(id)) elements.set(id, makeElement(id)); return elements.get(id); };
  const handlers = {};
  const bars = [];
  let price = 10;
  for (let i = 0; i < 80; i++) {
    const day = new Date(Date.UTC(2026, 5, 1 + i)).toISOString().slice(0, 10);
    price = price + Math.sin(i / 4) * 0.3 + 0.02;
    bars.push({day, open: +(price - 0.1).toFixed(2), close: +(price + 0.05).toFixed(2),
      high: +(price + 0.25).toFixed(2), low: +(price - 0.25).toFixed(2), volume: 100000});
  }
  const context = {
    console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    JSON, Math, Date, Number, String, Object, Array, Set, Map, Promise, Error, RegExp, isFinite, parseFloat, parseInt,
    saved: {portfolio: {stocks: [
      {code: '002475', name: '立讯精密', shares: 100, cost: 10},
      {code: '600487', name: '亨通光电', shares: 200, cost: 20},
      {code: '000725', name: '京东方A', shares: 300, cost: 4}
    ]}, quotes: {}, watchRows: [{code: '000001', name: '平安银行'}]},
    config: {grid: {}},
    request: async p => JSON.stringify(p.includes('history') ? bars : []),
    symbol: code => 'sz' + code, cnDay: () => '2026-12-17', cnTime: () => '10:00:00',
    money: n => Number(n).toFixed(2), escapeHtml: s => String(s), renderTargets: () => {},
    StockApp: {isWatched: () => false},
    document: {
      getElementById: listed,
      activeElement: null,
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); }
    },
    addEventListener() {}
  };
  context.$ = listed;
  context.window = context;
  context.globalThis = context;
  context.StockCore = undefined;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(RAW, 'core.js'), 'utf8'), context, {filename: 'core.js'});
  context.Core = context.StockCore;
  vm.runInContext(fs.readFileSync(path.join(RAW, 'chart.js'), 'utf8'), context, {filename: 'chart.js'});

  const open = code => { for (const fn of handlers.click || []) fn({target: {closest: () => ({dataset: {stock: code}})}}); };
  const tick = () => new Promise(r => setTimeout(r, 20));

  open('002475');
  await tick();
  listed('chart-kind').value = '0';
  listed('chart-kind').onchange();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(listed('stock-switch').hidden, false);
  assert.equal(listed('stock-switch-pos').textContent, '1 / 3');
  assert.equal(listed('stock-name').textContent, '立讯精密');

  listed('next-stock').onclick();
  await tick();
  assert.equal(listed('stock-code').textContent, '600487');
  assert.equal(listed('stock-name').textContent, '亨通光电');
  assert.equal(listed('stock-switch-pos').textContent, '2 / 3');
  assert.match(listed('stock-position').textContent, /持仓 200 股/);
  assert.match(listed('chart-status').textContent, /共 60 个交易日/);

  listed('next-stock').onclick();
  await tick();
  assert.equal(listed('stock-code').textContent, '000725');
  assert.equal(listed('stock-switch-pos').textContent, '3 / 3');

  listed('next-stock').onclick();
  await tick();
  assert.equal(listed('stock-code').textContent, '002475', '最后一只再点下一只回到第一只');
  assert.equal(listed('stock-switch-pos').textContent, '1 / 3');

  listed('prev-stock').onclick();
  await tick();
  assert.equal(listed('stock-code').textContent, '000725', '第一只再点上一只跳到最后一只');
  assert.equal(listed('stock-switch-pos').textContent, '3 / 3');

  listed('stock-detail').close();
  open('000001');
  await tick();
  assert.equal(listed('stock-name').textContent, '平安银行');
  assert.equal(listed('stock-switch-pos').textContent, '— / 3');
  listed('next-stock').onclick();
  await tick();
  assert.equal(listed('stock-code').textContent, '002475', '自选股也能切到持仓第一只');
  assert.equal(listed('stock-switch-pos').textContent, '1 / 3');

  context.saved.portfolio.stocks = [context.saved.portfolio.stocks[0]];
  listed('stock-detail').close();
  open('002475');
  await tick();
  assert.equal(listed('stock-switch').hidden, true, '只有一只持仓时不显示切换栏');
});

test('chart.js 进入 K 线默认 1 分钟视图', async () => {
  const elements = new Map();
  const listed = id => { if (!elements.has(id)) elements.set(id, makeElement(id)); return elements.get(id); };
  const handlers = {};
  const minuteBars = Array.from({length: 40}, (_, i) => {
    const minute = 9 * 60 + 30 + i;
    return {day: '2026-12-18 ' + String(Math.floor(minute / 60)).padStart(2, '0') + ':' +
      String(minute % 60).padStart(2, '0') + ':00', open: 10, high: 10.2, low: 9.9, close: 10.1, volume: 1000};
  });
  const context = {
    console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    JSON, Math, Date, Number, String, Object, Array, Set, Map, Promise, Error, RegExp, isFinite, parseFloat, parseInt,
    saved: {portfolio: {stocks: [{code: '002475', name: '立讯精密', shares: 100, cost: 10}]}, quotes: {}},
    config: {grid: {}},
    request: async p => JSON.stringify(p.includes('minute1/') ? minuteBars : []),
    symbol: code => 'sz' + code, cnDay: () => '2026-12-18', cnTime: () => '15:00:00',
    money: n => Number(n).toFixed(2), escapeHtml: s => String(s), renderTargets: () => {},
    StockApp: {isWatched: () => false},
    document: {
      getElementById: listed,
      activeElement: null,
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); }
    },
    addEventListener() {}
  };
  context.$ = listed;
  context.window = context;
  context.globalThis = context;
  context.StockCore = undefined;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(RAW, 'core.js'), 'utf8'), context, {filename: 'core.js'});
  context.Core = context.StockCore;
  vm.runInContext(fs.readFileSync(path.join(RAW, 'chart.js'), 'utf8'), context, {filename: 'chart.js'});

  const open = (code = '002475') => { for (const fn of handlers.click || []) fn({target: {closest: () => ({dataset: {stock: code}})}}); };
  const tick = () => new Promise(r => setTimeout(r, 20));

  open();
  await tick();
  assert.equal(listed('chart-kind').value, '1');
  assert.equal(listed('chart-period').hidden, true, '分钟视图不显示日线周期按钮');
  assert.match(listed('chart-status').textContent, /1 分钟 K 线 · 共 40 根/);
  assert.equal(listed('chart-indicator').value, 'MACD', '默认技术指标为 MACD');
  assert.equal(listed('indicator').hidden, false);

  listed('chart-indicator').value = 'RSI';
  listed('chart-indicator').onchange();
  listed('chart-kind').value = '5';
  listed('chart-kind').onchange();
  await tick();
  assert.match(listed('chart-status').textContent, /K 线加载失败/);

  listed('stock-detail').close();
  open();
  await tick();
  assert.equal(listed('chart-kind').value, '1', '重新进入 K 线回到默认 1 分钟');
  assert.equal(listed('chart-indicator').value, 'MACD', '重新进入 K 线回到默认 MACD');
  assert.match(listed('chart-status').textContent, /1 分钟 K 线/);

  listed('stock-detail').close();
  context.config.hkPortfolio = [{code:'00981', name:'中芯国际', cost:51, shares:500}];
  context.request = async path => {
    if (path === 'api/hkminutes/00981') return JSON.stringify({data:{code:'00981', trends:[
      '2026-12-18 11:59,50,51,52,49,100', '2026-12-18 12:00,51,52,53,50,200',
      '2026-12-18 13:01,53,54,55,52,300', '2026-12-18 15:59,54,55,56,53,400'
    ]}});
    if (path === 'api/hkhistory/00981') return JSON.stringify({data:{hk00981:{qfqday:[
      ['2026-12-17','50','51','52','49','1000']
    ]}}});
    throw Error(path);
  };
  open('00981');
  await tick();
  assert.match(listed('stock-position').textContent, /500 股.*港元/);
  assert.match(listed('chart-status').textContent, /1 分钟 K 线/);
  assert.equal(listed('chart-period').hidden, true);
  listed('chart-kind').value = '1';
  listed('chart-kind').onchange();
  await tick();
  assert.match(listed('chart-status').textContent, /1 分钟 K 线 · 共 3 根/);
  listed('chart-kind').value = '60';
  listed('chart-kind').onchange();
  await tick();
  assert.match(listed('chart-status').textContent, /60 分钟 K 线 · 共 2 根/);
  assert.match(listed('bar-day').textContent, /14:00/);
  listed('prev-bar').onclick();
  assert.match(listed('bar-day').textContent, /12:00/);
  assert.match(listed('bar-data').innerHTML, /53.00/);
  listed('chart-kind').value = '0';
  listed('chart-kind').onchange();
  await tick();
  assert.match(listed('chart-status').textContent, /1 个交易日.*前复权/);
  assert.equal(listed('target-settings').hidden, false);
  assert.equal(listed('target-unit').textContent,'港元');
  listed('prev-stock').onclick();
  await tick();
  assert.equal(listed('target-settings').hidden, false);

});
