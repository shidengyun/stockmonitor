'use strict';
/* app.js 渲染层冒烟测试：用最小 DOM 桩执行启动流程，确保所有渲染分支不抛错。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const RAW = path.join(__dirname, '../../entry/src/main/resources/rawfile');

function makeElement(id) {
  const el = {
    id, innerHTML: '', textContent: '', value: '', checked: false, hidden: false, disabled: false,
    open: false, dataset: {}, style: {}, selectedIndex: 0, clientWidth: 320, clientHeight: 170,
    classList: {add() {}, remove() {}, toggle() {}, contains() { return false; }},
    children: [],
    addEventListener() {}, removeEventListener() {},
    querySelector() { return makeElement('q'); },
    querySelectorAll() { return []; },
    appendChild(child) { this.children.push(child); return child; },
    replaceChildren() { this.children = []; },
    showModal() { this.open = true; },
    close() { this.open = false; },
    getContext() {
      return new Proxy({}, {get: (t, k) => (k in t ? t[k] : () => {})});
    }
  };
  return el;
}

test('app.js 启动与渲染冒烟', async () => {
  const elements = new Map();
  const store = new Map();
  const listed = id => {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  };
  const saved = {
    events: [{at: '2026-12-17 10:00:00', text: '测试事件'}],
    state: {'002475': {current_grid: 1, total_profit: 800, trades: []}},
    portfolio: {total_value: 200000, total_cost: 180000, total_profit: 20000, total_profit_pct: 11.11, stocks: [
      {code: '002475', name: '立讯精密', shares: 4900, cost: 55.69, current: 58, value: 284200, profit: 11319,
        signal: {buy: 50, sl: 45, tp: 65, signal: '可买入'}, grid: [1, '49.58 (x)', '48.42', 800]}
    ]},
    quotes: {'002475': {price: 58, previousClose: 57, stamp: '2026-12-17 10:00:00'}},
    watchRows: [{code: '000725', name: '京东方A', price: 4.4, pct: 1.15, signal: {buy: 4, sl: 3.8, tp: 5, signal: '观望'}, quote: true}],
    targets: [{code: '002475', name: '立讯精密', direction: 'up', price: 60}],
    pctState: {day: '2026-12-17', base: {}, notified: {}}
  };
  store.set('monitor', JSON.stringify(saved));
  store.set('watch', JSON.stringify([{code: '000725', name: '京东方A'}]));
  store.set('trades', JSON.stringify([{at: '2026-12-17 10:00:00', code: '002475', name: '立讯精密', action: 'SELL', price: 48.53, shares: 200, realized: 123.4, note: ''}]));
  store.set('snapshots', JSON.stringify([{day: '2026-12-16', total_value: 190000, total_cost: 180000, total_profit: 10000, total_profit_pct: 5.5, day_pnl: 100, grid_profit: 50, alerts: 1, scan_picks: 2, saved_at: 1}, {day: '2026-12-17', total_value: 200000, total_cost: 180000, total_profit: 20000, total_profit_pct: 11.1, day_pnl: 200, grid_profit: 80, alerts: 2, scan_picks: 3, saved_at: 2}]));
  store.set('scan-history', JSON.stringify([{day: '2026-12-16', picks: [{code: '600487', name: '亨通光电', buy_price: 37, stop_loss: 35, take_profit: 41}]}, {day: '2026-12-17', picks: [{code: '600487', name: '亨通光电', buy_price: 37.2, stop_loss: 35, take_profit: 41}]}]));
  store.set('pending-grid', JSON.stringify([{id: 'g1', at: '2026-12-17 10:00:00', code: '002475', name: '立讯精密', action: 'SELL', grid: 1, price: 48.53, shares: 200, text: '网格卖出', status: 'pending'}]));

  const context = {
    console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    location: {origin: 'https://stock-monitor.invalid'},
    TextDecoder, Uint8Array, ArrayBuffer, URL, JSON, Math, Date, Number, String, Object, Array, Set, Map, Promise, Error, RegExp,
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k)
    },
    document: {
      getElementById: listed,
      querySelectorAll: () => [],
      addEventListener() {},
      dispatchEvent() {}
    },
    fetch: async url => {
      const file = path.join(RAW, url);
      if (!fs.existsSync(file)) return {ok: false, status: 404};
      const buf = fs.readFileSync(file);
      return {ok: true, status: 200, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)};
    },
    loadPyodide: async () => ({
      globals: {get: () => () => true},
      runPython: code => (/is_holiday/.test(String(code)) ? true : ''),
      loadPackage: async () => {},
      unpackArchive: () => {}
    })
  };
  context.window = context;
  context.globalThis = context;
  context.addEventListener = () => {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(RAW, 'core.js'), 'utf8'), context, {filename: 'core.js'});
  vm.runInContext(fs.readFileSync(path.join(RAW, 'app.js'), 'utf8'), context, {filename: 'app.js'});
  await new Promise(r => setTimeout(r, 30));

  assert.match(listed('position-list').innerHTML, /立讯精密/);
  assert.match(listed('position-list').innerHTML, /模拟网格累计收益 800\.00/);
  assert.match(listed('watch-list').innerHTML, /京东方A/);
  assert.match(listed('watch-list').innerHTML, /观望/);
  assert.match(listed('pending-grid').innerHTML, /确认为已成交/);
  assert.match(listed('trade-list').innerHTML, /立讯精密/);
  assert.match(listed('stats-summary').textContent, /12-17 收盘/);
  assert.match(listed('snapshot-list').innerHTML, /12-16/);
  assert.match(listed('scan-history').innerHTML, /连续 2 日/);
  assert.match(listed('config-portfolio').innerHTML, /立讯精密/);
  assert.match(listed('config-grid').innerHTML, /data-grid="002475"/);
  assert.equal(listed('value').textContent, '200,000.00');
  assert.equal(typeof context.StockApp.toggleWatch, 'function');
  assert.equal(context.StockApp.isWatched('000725'), true);
});
