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
