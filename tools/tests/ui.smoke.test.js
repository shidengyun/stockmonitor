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
    addEventListener() {}, removeEventListener() {}, focus() {}, reset() {},
    querySelector() { return makeElement('q'); },
    querySelectorAll() { return []; },
    append(t) { this.textContent+=t; },
    appendChild(child) { this.children.push(child); return child; },
    replaceChildren() { this.children = []; },
    showModal() { this.open = true; },
    close() { this.open = false; },
    getContext() {
      return new Proxy({createLinearGradient: () => ({addColorStop() {}})}, {get: (t, k) => (k in t ? t[k] : () => {})});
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

  let engineConfig;
  const context = {
    console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    location: {origin: 'https://stock-monitor.invalid'},
    Event, TextDecoder, Uint8Array, ArrayBuffer, URL, JSON, Math, Date, Number, String, Object, Array, Set, Map, Promise, Error, RegExp,
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k)
    },
    document: {
      getElementById: listed, createElement: makeElement,
      querySelectorAll: () => [],
      addEventListener() {},
      dispatchEvent() {}
    },
    fetch: async url => {
      if (url === 'api/hkquote/00981') {
        const body = Buffer.from('var hq_str_rt_hk00981="SMIC,SMIC,51.05,50.1,51.05,51.05,51.05,0.95,1.896,51,51.05,14345050,281000,72.684,0,93,41.06,2026/12/18,09:20:17";');
        return {ok: true, arrayBuffer: async () => body};
      }
      const file = path.join(RAW, url);
      if (!fs.existsSync(file)) return {ok: false, status: 404};
      const buf = fs.readFileSync(file);
      return {ok: true, status: 200, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)};
    },
    loadPyodide: async () => ({
      globals: {get: name => {
        if (name === 'initialize') return cfg => { engineConfig = JSON.parse(cfg); };
        if (name === 'portfolio_valuation') return () => JSON.stringify({
          stocks: engineConfig.portfolio.filter(r=>r.shares>0),
          total_value: 6960, total_cost: 2814.72, total_profit: 4145.28, total_profit_pct: 147.27
        });
        return () => true;
      }},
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

  assert.match(listed('hk-position-list').innerHTML, /中芯国际.*00981\.HK.*500 股.*56\.811 港元.*28,405\.50 港元/);
  assert.equal(listed('hk-positions').hidden, false);
  assert.match(listed('hk-position-list').innerHTML, /data-stock="00981"/);
  assert.match(listed('hk-position-list').innerHTML, /市值 25,525.00 港元/);
  assert.match(listed('hk-position-list').innerHTML, /浮动盈亏 -2,880.50 港元/);
  assert.match(listed('hk-position-list').innerHTML, /2026-12-18 09:20:17/);
  assert.match(listed('position-list').innerHTML, /立讯精密/);
  assert.match(listed('position-list').innerHTML, /模拟网格累计收益 800\.00/);
  assert.match(listed('position-list').innerHTML, /上涨目标价 60.00 元 · 还差 3.45%/);
  assert.match(listed('position-list').innerHTML, /\+1.75%/);
  assert.equal(listed('day-pnl').textContent, '+3,206.00');
  assert.equal(listed('day-return').textContent, '+1.10%');
  assert.deepEqual(Array.from(vm.runInContext(`
    (() => {
      const day = '2026-12-17';
      const rows = ['a','b','c'].map(code => ({code}));
      rows[1].gridInfo = {buy:{price:9.5}};
      const cache = {quotes:{a:{price:10},b:{price:10}}, targets:[
        {code:'a',direction:'up',price:10.1,expires:'2026-12-16'},
        {code:'a',direction:'down',price:10,repeat:true},
        {code:'a',direction:'trail',price:12,pct:10}],
        targetState:{'a-down':{triggeredDay:day},'a-trail':{peak:12}}};
      const reminders = new Map(rows.map(r=>[r.code,nearestReminder(r,cache,day)]));
      const sorted = orderPositions(rows.reverse(),new Map(),'nearest',reminders);
      return [sorted.map(r=>r.code).join(''),reminders.get('a').label,reminders.get('a').gap];
    })()
  `,context)), ['abc','回落止盈价',0]);
  assert.match(listed('watch-list').innerHTML, /京东方A/);
  assert.match(listed('watch-list').innerHTML, /观望/);
  assert.match(listed('pending-grid').innerHTML, /核对实际成交/);
  assert.match(listed('trade-list').innerHTML, /立讯精密/);
  assert.match(listed('stats-summary').textContent, /12-17 收盘/);
  assert.match(listed('snapshot-list').innerHTML, /12-16/);
  assert.match(listed('scan-history').innerHTML, /连续 2 日/);
  assert.match(listed('config-portfolio').innerHTML, /立讯精密/);
  assert.match(listed('config-grid').innerHTML, /data-grid="002475"/);
  assert.equal(listed('value').textContent, '200,000.00');
  assert.equal(typeof context.StockApp.toggleWatch, 'function');
  assert.equal(context.StockApp.isWatched('000725'), true);

  const cell = (x,y,value) => ({x,y,value,h:.02});
  context.notices = {pickHoldingsImage: async () => JSON.stringify([
    cell(.1,.1,'市值'), cell(.5,.1,'持仓/可用'), cell(.7,.1,'成本/现价'),
    cell(.1,.2,'立讯精密'), cell(.5,.2,'125'), cell(.7,.2,'23.456')
  ])};
  await listed('pick-holdings').onclick();
  assert.equal(listed('image-preview').open, true);
  assert.match(listed('image-rows').innerHTML, /23.456/);
  listed('cancel-image').onclick();
  assert.equal(store.has('config-override'), false);
  const formRow = (code,name,shares,cost) => ({
    dataset:{code}, querySelector:selector=>({value:String({name,shares,cost,available:''}[selector.match(/"(.+)"/)[1]])})
  });
  context.document.querySelectorAll = selector=>selector.startsWith('#config-portfolio') ?
    [formRow('002475','立讯精密',100,20),formRow('600487','亨通光电',200,30),formRow('00981','中芯国际',500,56.811)] : [];
  await listed('pick-holdings').onclick();
  listed('image-rows').querySelectorAll = ()=>[{dataset:{importCode:'002475'},
    querySelector:selector=>({'[data-select]':{checked:true},'[data-shares]':{valueAsNumber:120},
      '[data-cost]':{valueAsNumber:23.456},'[data-available]':{value:''}}[selector])}];
  await listed('apply-image').onclick();
  assert.equal(listed('image-preview').open,false);
  assert.deepEqual(JSON.parse(store.get('config-override')).portfolio,[
    {code:'002475',name:'立讯精密',shares:120,cost:23.456},
    {code:'600487',name:'亨通光电',shares:200,cost:30}
  ]);

  assert.match(listed('image-missing').innerHTML,/亨通光电/);
  listed('image-missing').querySelectorAll = () => [{dataset:{clearCode:'600487'}}];
  await listed('pick-holdings').onclick();
  await listed('apply-image').onclick();
  assert.match(listed('image-feedback').textContent,/当前 A 股持仓 1 只/);
  assert.match(listed('position-list').innerHTML,/120 股/);
  assert.doesNotMatch(listed('position-list').innerHTML,/亨通光电/);
  assert.match(listed('risk-overview').innerHTML,/持仓数量<\/small><b>2 只.*A 股 1 只 · 港股 1 只/);
  assert.equal(JSON.parse(store.get('monitor')).portfolio.stocks[0].cost,23.456);
  assert.equal(listed('value').textContent,'6,960.00');

  listed('alert-sound').checked=false;
  listed('preview-alert').onclick();
  assert.equal(listed('price-alert').open,true);
  assert.match(listed('price-alert-title').textContent,/止损、止盈提醒预览/);
  listed('dismiss-alert').onclick();
  let reports = [{at:'2026-12-17 10:00:00',text:'立讯精密 002475 · 止损提醒：现价 45.00 元，止损价 45.00 元'}];
  context.notices.drainReports = () => JSON.stringify(reports.splice(0));
  await context.StockApp.refresh();
  assert.equal(listed('price-alert-title').textContent,'持仓止损提醒');
  assert.match(listed('price-alert-list').children[0].textContent,/45.00 元/);
  listed('dismiss-alert').onclick();
  await context.StockApp.refresh();
  assert.equal(listed('price-alert').open,false);

  reports.push({at:'2026-12-17 10:05:00',text:'立讯精密 002475 · 冲高回落（1 分钟）10:04 极值 48.00 → 10:05 收盘确认 47.50'});
  await context.StockApp.refresh();
  assert.equal(listed('price-alert').open,true);
  assert.match(listed('price-alert-list').children[0].textContent,/冲高回落/);
  listed('dismiss-alert').onclick();

  // 走前台行情刷新入口，验证策略结果会在当前页面直接弹出。
  context.Event = class { constructor(type) { this.type=type; } };
  vm.runInContext(`
    levels = new Set(config.portfolio.map(r=>r.code)); levelsDay=cnDay();
    watch = [];
    const originalRequest = request;
    request = async path => path==='config.json' ? originalRequest(path) : '';
    parseQuotes = () => ({'002475':{price:60,previousClose:55,stamp:cnDay()+' 10:00:00'}});
    engine.tick = () => JSON.stringify({portfolio:{stocks:[],total_value:0,total_profit:0,total_profit_pct:0},
      alerts:['⚠️ 止盈提醒 002475 立讯精密 · 现价 60.00 = 止盈价 60.00'],
      priceAlerts:['⚠️ 止盈提醒 002475 立讯精密 · 现价 60.00 = 止盈价 60.00'],state:{},active:true});
  `, context);
  context.notices.publish = ()=>{};
  context.notices.setRules = ()=>{};
  await context.StockApp.refresh();
  assert.equal(listed('price-alert').open,true);
  assert.equal(listed('price-alert-title').textContent,'持仓止盈提醒');
  assert.match(listed('price-alert-list').children[0].textContent,/002475.*60.00/);
  listed('dismiss-alert').onclick();

  const trigger = {dataset:{confirmGrid:'g1'}};
  await listed('pending-grid').onclick({target:{closest:q=>q==='[data-confirm-grid]' ? trigger : null}});
  assert.equal(listed('trade-price').value,48.53);
  assert.equal(listed('trade-shares').value,200);
  vm.runInContext("configOverride.portfolio[0].available=100; configOverride.portfolio[0].availableDay=cnDay()",context);
  listed('trade-shares').valueAsNumber=101; listed('trade-price').valueAsNumber=48.70; listed('trade-fee').valueAsNumber=5;
  await listed('trade-form').onsubmit({preventDefault(){}});
  assert.match(listed('trade-feedback').textContent,/超过可卖/);
  listed('trade-shares').valueAsNumber=80;
  await listed('trade-form').onsubmit({preventDefault(){}});
  const latest=JSON.parse(store.get('trades'))[0];
  assert.equal(latest.price,48.70); assert.equal(latest.shares,80); assert.equal(latest.fee,5);
  assert.equal(latest.signalPrice,48.53); assert.equal(latest.gridId,'g1');
  assert.equal(JSON.parse(store.get('config-override')).portfolio[0].available,20);
  assert.deepEqual(JSON.parse(store.get('pending-grid')),[]);
});
