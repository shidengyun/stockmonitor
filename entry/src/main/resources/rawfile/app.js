'use strict';
const $ = id => document.getElementById(id);
const Core = window.StockCore;
const money = n => Number(n).toLocaleString('zh-CN', {minimumFractionDigits:2, maximumFractionDigits:2});
const symbol = code => (/^[569]/.test(code) ? 'sh' : /^[48]/.test(code) ? 'bj' : 'sz') + code;
const cnDay = () => new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const cnTime = () => new Date(Date.now()+8*3600000).toISOString().slice(11,19);
const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const read = (key, fallback) => JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback));
const write = (key, value) => localStorage.setItem(key, JSON.stringify(value));
const WATCH_KEY='watch', CFG_KEY='config-override', TRADES_KEY='trades', SNAP_KEY='snapshots',
  SCANH_KEY='scan-history', PENDING_KEY='pending-grid', SCANNER_KEY='scanner', TRACKING_KEY='scan-tracking',
  BRIEF_KEY='brief-flags';
// Replay a pending fill if the app closed between the three local storage writes.
function finishFill(commit) {
  write(CFG_KEY,commit.config);
  write(TRADES_KEY,commit.trades);
  write(PENDING_KEY,commit.pending);
  localStorage.removeItem('pending-fill-commit');
}
const interruptedFill = read('pending-fill-commit',null);
if (interruptedFill) finishFill(interruptedFill);
let engine, py, config, busy = false, scanRunning = false, stopScan = false, pool, scanner;
let levelsDay = '', levels = new Set();
let saved = read('monitor', {events:[],state:null,portfolio:null,quotes:{}});
let watch = read(WATCH_KEY, []);
let configOverride = read(CFG_KEY, null);
let trades = read(TRADES_KEY, []);
let snapshots = read(SNAP_KEY, []);
let scanHistory = read(SCANH_KEY, []);
let pendingGrid = read(PENDING_KEY, []);
let scanTracking = read(TRACKING_KEY, null);
let briefFlags = Object.assign({premarket:false, noon:false, close:false}, read(BRIEF_KEY, {}));
let importedTrades = [];

async function request(path, encoding='utf-8') {
  const res = await fetch(path,{cache:'no-store'});
  if (!res.ok) throw Error('数据请求失败 ' + res.status);
  return new TextDecoder(encoding).decode(await res.arrayBuffer());
}
function parseQuotes(body) {
  return Core.parseQuotes(body).quotes;
}
const orderControl = $('position-order');
orderControl.value = localStorage.getItem('position-order') || 'default';
if (orderControl.selectedIndex < 0) orderControl.value = 'default';
orderControl.onchange = () => {
  localStorage.setItem('position-order', orderControl.value);
  render(saved);
};
function nearestReminder(row, cache, day) {
  const price = cache.quotes?.[row.code]?.price;
  if (!Number.isFinite(price) || price <= 0) return null;
  let nearest = null;
  function consider(label, target, upward) {
    if (!Number.isFinite(target) || target <= 0) return;
    const gap = Math.max(0, upward ? target - price : price - target) / price * 100;
    if (!nearest || gap < nearest.gap) nearest = {label, target, gap};
  }
  consider('网格买入价', row.gridInfo?.buy?.price, false);
  consider('网格卖出价', row.gridInfo?.sell?.price, true);
  for (const t of cache.targets || []) {
    if (t.code !== row.code || (t.expires && t.expires < day)) continue;
    const state = cache.targetState?.[t.code + '-' + t.direction];
    if (t.repeat && state?.triggeredDay === day) continue;
    if (t.direction === 'trail') {
      if (state?.peak > 0) consider('回落止盈价', state.peak * (1 - t.pct / 100), false);
      else consider('回落提醒激活价', t.price, true);
    } else if (t.direction === 'up' || t.direction === 'down') {
      consider(t.direction === 'up' ? '上涨目标价' : '下跌目标价', t.price, t.direction === 'up');
    }
  }
  if (isHkCode(row.code)) {
    const s = hkLevels[row.code];
    if (s) {
      consider('止损价', s.sl, false);
      consider('止盈价', s.tp, true);
      if (s.buyAlert) consider('策略买入价', s.buy, false);
    }
  }
  return nearest;
}

function orderPositions(stocks, daily, mode, reminders) {
  if (mode === 'default') return stocks;
  function score(row) {
    if (mode === 'nearest') return reminders.get(row.code) ? -reminders.get(row.code).gap : undefined;
    if (mode === 'weight') return row.value;
    if (!daily.has(row.code)) return undefined;
    return mode === 'loss' ? -daily.get(row.code) : daily.get(row.code);
  }
  return [...stocks].sort((a, b) => {
    const first = score(a), second = score(b);
    if (first === undefined) return second === undefined ? 0 : 1;
    if (second === undefined) return -1;
    return second - first;
  });
}
function monitorStatusText(code, quote, cache, background) {
  const today = cnDay(), calculated = cache.levelTimes?.[code];
  const age = quote ? Date.now()-Date.parse(quote.stamp.replace(' ','T')+'+08:00') : Infinity;
  const clock = cnTime().slice(0,5);
  const session = (clock >= '09:30' && clock <= '11:30') || (clock >= '13:00' && clock <= '15:00');
  let foreground = '等待有效报价';
  if (calculated?.startsWith(today) && cache.marketDay === today && !cache.tradingDay) foreground = '休市';
  else if (!calculated?.startsWith(today)) foreground = '等待今日点位';
  else if (!session) foreground = '休市时段';
  else if (age >= -90000 && age <= 300000 && cache.liveCodes?.includes(code)) foreground = '监控中';
  const rule = !background?.day ? '待同步' : background.day !== today ? '已过期' :
    !background.codes?.includes(code) ? '未配置' : !background.tradingDay ? '休市' :
    background.running ? '已启用' : '后台任务未就绪';
  return '止盈止损 · '+foreground+'（点位 '+(calculated||'尚未生成')+'） · 后台规则 '+rule+' '+(background?.day||'');
}

let displayedDay = '', displayedDaily = null, lastAttribution = null;
const brokerTotals = read('broker-pnl', {});
function renderBrokerDiff() {
  const actual = brokerTotals[displayedDay];
  $('broker-diff').textContent = actual == null || !displayedDaily ? '' :
    displayedDaily.missing.length || !displayedDaily.rows.length ? '缺少完整数据，暂无法核对差额。' :
    '应用估算减券商盈亏：'+money(displayedDaily.total-actual)+' 元';
}
$('broker-pnl').oninput = () => {
  if (!displayedDay) return;
  const v = $('broker-pnl').valueAsNumber;
  if (Number.isFinite(v)) brokerTotals[displayedDay] = v;
  else delete brokerTotals[displayedDay];
  write('broker-pnl',brokerTotals);
  renderBrokerDiff();
};
function renderDaily(day, daily) {
  displayedDay = day || ''; displayedDaily = daily;
  const breakdown = $('daily-breakdown');
  breakdown.textContent = !day ? '等待行情' : day+' · '+(daily.inferred?'日初股数由当前持仓和已录入的成交反推':'日初股数来自上一交易日收盘快照')+
    ' · 费用按已录入金额计算';
  for (const row of daily.rows) {
    const line = document.createElement('p');
    const name = config?.portfolio.find(r=>r.code===row.code)?.name || row.code;
    line.textContent = name+' · 日初 '+row.start+' 股 · 昨仓 '+money(row.carry)+' · 成交贡献 '+money(row.intraday)+' · 费用 '+money(row.fees)+' · 合计 '+money(row.pnl);
    breakdown.appendChild(line);
  }
  if (daily.missing.length) breakdown.append('；待核对：'+daily.missing.join('、'));
  if (document.activeElement !== $('broker-pnl')) $('broker-pnl').value = brokerTotals[displayedDay] ?? '';
  renderBrokerDiff();
}
function openingFor(cache,day) {
  if (!day || cache.marketDay!==day) return undefined;
  return snapshots.find(s=>s.day===cache.previousDay)?.closingShares;
}
const hkQuotes = read('hk-quotes', {});
const hkStatus = new Map();
let hkRefreshing = false;
const hkLevels = read('hk-levels', {});
const hkGrids = read('hk-grid-alerts', {});
const isHkCode = code => /^\d{5}$/.test(code);
function hkStocks() {
  return [...new Map([...(saved.targets||[]).filter(t=>isHkCode(t.code)), ...watch.filter(w=>isHkCode(w.code)), ...(config?.hkPortfolio || [])]
    .map(r=>[r.code,r])).values()];
}
function levelBoxes(s) { return s ? '<div class="level-grid"><span><small>买入</small><b>'+s.buy+'</b></span><span><small>止损</small><b>'+s.sl+'</b></span><span><small>止盈</small><b>'+s.tp+'</b></span></div>' : ''; }
function positionHeader(r,quote,hk) {
  const change = quote?.previousClose>0 ? (quote.price/quote.previousClose-1)*100 : null;
  const digits = hk ? 3 : Core.gridPrecision(r.code);
  return '<button type="button" class="stock-link position-link" data-stock="'+r.code+'"><span class="stock-id"><b>'+escapeHtml(r.name)+'</b><small>'+r.code+(hk?'.HK':'')+' · K 线 ›</small></span>'+
      '<span class="quote-column"><small>现价</small><b class="price">'+(quote?quote.price.toFixed(digits):'—')+'</b></span>'+
      '<span class="quote-column"><small>涨跌幅</small><b class="'+(change>0?'up':change<0?'down':'')+'">'+(change==null?'—':Core.signedMoney(change)+'%')+'</b></span></button>';
}
function reminderLine(reminder,unit) {
  const targetPrice = reminder?.target.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:3});
  return (reminder ? '<p class="reminder-distance">'+reminder.label+' '+targetPrice+' '+unit+' · '+(reminder.gap===0?'已达到':reminder.gap<0.01?'相差不足 0.01%':'还差 '+reminder.gap.toFixed(2)+'%')+'</p>' : '');
}
function renderHkPositions() {
  const holdings = (config?.hkPortfolio || []).filter(r=>r.shares>0);
  $('hk-positions').hidden = !holdings.length;
  const expanded = new Set([...document.querySelectorAll('#hk-position-list details[open]')].map(d=>d.dataset.code));
  const cache = {...saved,quotes:hkQuotes}, day = cnDay();
  const daily = new Map(), reminders = new Map();
  const rows = holdings.map(r=>{
    const q = hkQuotes[r.code];
    if (q?.previousClose>0) daily.set(r.code,(q.price-q.previousClose)*r.shares);
    reminders.set(r.code,nearestReminder({...r,gridInfo:hkGrids[r.code]?.info},cache,day));
    return {...r,value:q ? q.price*r.shares : undefined};
  });
  let bg;
  try { if (typeof notices !== 'undefined' && notices.monitorStatus) bg=JSON.parse(notices.monitorStatus()); } catch {}
  $('hk-position-list').innerHTML = orderPositions(rows,daily,orderControl.value,reminders).map(r => {
    const quote = hkQuotes[r.code];
    const pnl = quote && (quote.price - r.cost) * r.shares;
    const valuation = quote ? '<p class="hk-line">现价 '+quote.price+' 港元 · 市值 '+money(quote.price*r.shares)+' 港元</p>'+
      '<p class="hk-pnl '+(pnl >= 0 ? 'up' : 'down')+'">浮动盈亏 '+Core.signedMoney(pnl)+' 港元（'+
      ((quote.price/r.cost-1)*100).toFixed(2)+'%）</p>' : '';
    const status = hkStatus.get(r.code) || (quote ? '上次报价' : '等待行情');
    const signal = hkLevels[r.code];
    const grid = hkGrids[r.code]?.info;
    const gridStatus = grid ? '网格提醒 · 下格买入 '+(grid.buy?.price??'—')+'　上格卖出 '+(grid.sell?.price??'—')+' 港元' :
      hkGrids[r.code] === null ? '网格提醒已关闭' : '网格提醒已开启 · 等待有效报价校准';
    const reminder = reminders.get(r.code);
    const nativeStatus = bg?.hkDay===day && bg.hkCodes?.includes(r.code) ? (bg.running?'已启用':'后台任务未就绪') : '待同步';
    const monitoring = Core.liveHkQuote(quote,Date.now()) ? '监控中' : '等待交易时段有效报价';
    return '<article class="holding">'+positionHeader(r,quote,true)+reminderLine(reminder,'港元')+
      '<p class="monitor-note">'+gridStatus+'</p>'+
      '<div class="holding-meta"><div class="row meta"><span>'+r.shares+' 股 · 每股成本 '+r.cost+' 港元</span><span>持仓成本 '+money(r.shares*r.cost)+' 港元</span></div>'+
      valuation+(quote?.previousClose>0?'<p>当日（按现持股数估算） '+Core.signedMoney((quote.price-quote.previousClose)*r.shares)+' 港元</p>':'')+'</div>'+
      '<div class="holding-foot"><p class="monitor-note">'+status+(quote ? ' · 新浪 '+escapeHtml(quote.stamp)+'（香港时间）' : '')+'</p><p class="monitor-note">止盈止损 · '+(signal?monitoring:'等待策略点位')+' · 后台规则 '+nativeStatus+'</p></div>'+
      '<details data-code="'+r.code+'" '+(expanded.has(r.code)?'open':'')+'><summary>'+escapeHtml(signal?.signal||'策略数据待更新')+
      ' · 查看点位</summary>'+levelBoxes(signal)+(grid?'<p class="tag">网格 '+grid.current+'　下格买入 '+(grid.buy?.price??'—')+'　上格卖出 '+(grid.sell?.price??'—')+' 港元</p>':'')+(signal?'<p>点位 '+escapeHtml(signal.at)+' · 港元</p>':'')+'</details></article>';
  }).join('');
}

async function refreshHkQuotes() {
  if (hkRefreshing || document.hidden || !config) return;
  const stocks = hkStocks(), day = cnDay(), clock = cnTime(), live = [];
  hkRefreshing = true;
  try {
    await Promise.all(stocks.map(async ({code}) => {
      try {
        const quote = Core.parseHkQuote(await request('api/hkquote/'+code, 'gbk'), code);
        if (!quote || (hkQuotes[code] && quote.stamp < hkQuotes[code].stamp)) throw Error();
        hkQuotes[code] = quote;
        hkStatus.set(code, '最新报价');
        if (Core.liveHkQuote(quote, Date.now())) live.push(code);
      } catch {
        hkStatus.set(code, hkQuotes[code] ? '刷新失败 · 上次报价' : '暂无有效报价');
      }
    }));
    const custom = evaluateTargets(saved.targets || [], hkQuotes, document.hidden ? [] : live, {day,state:saved.targetState});
    for (const code of live) {
      const holding = config.hkPortfolio?.find(r=>r.code===code && r.shares>0);
      if (document.hidden || !holding || hkGrids[code] === null) continue;
      const grid = hkGrids[code] ||= {shares:holding.shares};
      const message = Core.updateHkGrid(grid,hkQuotes[code],holding.name,code);
      if (message) custom.messages.push(message);
    }
    write('hk-grid-alerts',hkGrids);
    const records = custom.messages.map(text=>({at:day+' '+clock,text}));
    saved = {...saved,targets:custom.pending,targetState:custom.state,events:[...records,...saved.events].slice(0,200)};
    write('monitor',saved);
    showPriceAlerts(custom.messages);
    if (records.length && typeof notices !== 'undefined') notices.publish(custom.messages.join('；'));
    const cutoff = clock >= '16:10:00' ? day : new Date(Date.parse(day+'T00:00:00Z')-86400000).toISOString().slice(0,10);
    if (engine?.analyze_hk) {

      await Promise.all(stocks.map(async ({code}) => {
        const q = hkQuotes[code];
        if (!q?.previousClose || (hkLevels[code]?.cutoff === cutoff && hkLevels[code].quoteDay === q.stamp.slice(0,10))) return;
        try {
          const raw = await request('api/hkhistory/'+code);
          const signal = JSON.parse(engine.analyze_hk(raw,code,q.price,q.previousClose,cutoff));
          if (signal) hkLevels[code] = {...signal,cutoff,quoteDay:q.stamp.slice(0,10),at:day+' '+clock};
        } catch (e) { console.warn('港股点位',code,String(e)); }
      }));
      write('hk-levels',hkLevels);
    }
    if (typeof notices !== 'undefined' && notices.setHkRules) {
      const signals = hkStocks().map(r => {
        const sig = hkLevels[r.code]?.cutoff === cutoff && hkLevels[r.code].quoteDay === day ? hkLevels[r.code] : null;
        return {code:r.code,name:r.name,holding:(config.hkPortfolio||[]).some(h=>h.code===r.code && h.shares>0),
          signal:sig?.signal||'',buy:sig?.buyAlert?sig.buy:0,sl:sig?.sl||0,tp:sig?.tp||0};
      });
      const grid = (config.hkPortfolio||[]).filter(r=>r.shares>0 && hkGrids[r.code]?.info).map(r=>{
        const {info,cfg} = hkGrids[r.code];
        return {code:r.code,name:r.name,buyLevel:info.buy?.level??null,buyPrice:info.buy?.price??null,
          sellLevel:info.sell?.level??null,sellPrice:info.sell?.price??null,shares:cfg.shares_per_grid};
      });
      notices.setHkRules(JSON.stringify({day,signals,grid}));
    }
    showBackgroundReports();
    renderTargets();
    renderWatch();
    if (records.length) render(saved);
    renderHkPositions();
    write('hk-quotes', hkQuotes);
    document.dispatchEvent(new Event('hk-quotes-updated'));
  } finally { hkRefreshing = false; }
}

function render(cache) {
  renderHkPositions();
  const p = cache.portfolio;
  const stocks = p ? p.stocks : config?.portfolio.filter(row => row.shares > 0);
  if (!stocks) return;
  if (!p) {
    $('value').textContent = '—';
    $('profit').textContent = '—';
  }
  if (p) {
    $('value').textContent = money(p.total_value);
    $('profit').textContent = Core.signedMoney(p.total_profit) + '（' + Core.signedMoney(p.total_profit_pct) + '%）';
  }
  const quoteDay = Object.values(cache.quotes || {}).map(q => q.stamp.slice(0,10)).sort().pop();
  const attribution = Core.dailyAttribution(quoteDay || cnDay(),stocks,cache.quotes,trades,openingFor(cache,quoteDay));
  lastAttribution = attribution;
  const daily = new Map(attribution.rows.map(r=>[r.code,r.pnl]));
  const openingValue = attribution.rows.reduce((sum, row) =>
    sum + row.start * cache.quotes[row.code].previousClose, 0);
  const complete = daily.size > 0 && !attribution.missing.length;
  $('day-pnl').textContent = daily.size ? Core.signedMoney(attribution.total) : '—';
  $('day-pnl').className = attribution.total > 0 ? 'gain' : attribution.total < 0 ? 'loss' : '';
  $('day-return').textContent = complete && openingValue > 0
    ? Core.signedMoney(100 * attribution.total / openingValue) + '%' : '';
  $('pnl-date').textContent = quoteDay || '';
  $('pnl-note').textContent = !daily.size ? '等待有效行情' : !complete ? '人民币元 · 部分持仓待核对' :
    openingValue > 0 ? '人民币元 · 按日初持仓市值计算涨跌幅' : '人民币元 · 日初持仓市值为零';
  renderDaily(quoteDay,attribution);
  let background;
  try { if (typeof notices!=='undefined') background=JSON.parse(notices.monitorStatus()); } catch {}
  renderTargets();
  const expanded = new Set([...document.querySelectorAll('#position-list details[open]')].map(d => d.dataset.code));
  const day = cnDay();
  const reminders = new Map(stocks.map(r => [r.code, nearestReminder(r, cache, day)]));
  $('position-list').innerHTML = orderPositions(stocks, daily, orderControl.value, reminders).map(r => {
    const quote = p && cache.quotes?.[r.code], s = r.signal, g = r.grid;
    const available = Core.sellableShares(config?.portfolio.find(item=>item.code===r.code),cnDay());
    return '<article class="holding">'+positionHeader(r,quote,false)+reminderLine(reminders.get(r.code),'元')+
      '<div class="holding-meta"><div class="row meta"><span>'+r.shares+' 股 · 可卖 '+(available ?? '待核对')+' · 成本 '+r.cost+'</span>'+(p?'<span class="'+(r.profit>=0?'up':'down')+'">盈亏 '+money(r.profit)+'</span>':'')+'</div>'+
      (p ? '<div class="row meta"><span>持仓占比 '+(p.total_value > 0 ? (100*r.value/p.total_value).toFixed(1)+'%' : '—')+'</span><span>当日 '+(daily.has(r.code)?money(daily.get(r.code))+' 元':'—')+'</span></div>' : '')+'</div>'+
      '<div class="holding-foot"><p class="quote-stamp">'+(quote?'行情 '+escapeHtml(quote.stamp):p?'缺少报价，按最近有效价或成本估值':'等待行情')+'</p>'+
      '<p class="monitor-note">'+escapeHtml(monitorStatusText(r.code,quote,cache,background))+'</p></div>'+
      '<details data-code="'+r.code+'" '+(expanded.has(r.code)?'open':'')+'><summary>'+escapeHtml(s?s.signal:'策略数据待更新')+' · 查看点位</summary>'+
      levelBoxes(s)+
      (g?'<div class="grid-box"><p class="tag">网格 '+g[0]+'　下格买入 '+escapeHtml(g[1])+'　上格卖出 '+escapeHtml(g[2])+'</p><p>模拟网格累计收益 '+money(g[3])+' 元</p></div>':'')+'</details></article>';
  }).join('');
  $('log').innerHTML = (cache.events || []).map(e=>'<div class="notice"><small>'+escapeHtml(e.at)+'</small><div>'+escapeHtml(e.text)+'</div></div>').join('') || '<p class="empty">暂无触发记录</p>';
  renderWatch();
  renderPendingGrid();
  renderTrades();
  renderRisk();
  pushWidget();
}
function pushWidget() {
  const p = saved.portfolio;
  if (!p || typeof notices === 'undefined' || typeof notices.setWidgetData !== 'function') return;
  try {
    notices.setWidgetData(JSON.stringify({value: money(p.total_value), profit: (p.total_profit >= 0 ? '+' : '-') + money(Math.abs(p.total_profit)),
      profitPct: (p.total_profit_pct >= 0 ? '+' : '') + p.total_profit_pct.toFixed(2) + '%',
      dayPnl: lastAttribution && lastAttribution.rows.length ? (lastAttribution.total >= 0 ? '+' : '-') + money(Math.abs(lastAttribution.total)) : '—',
      pending: String(pendingGrid.filter(x=>x.status==='pending').length), updated: cnDay() + ' ' + cnTime().slice(0,5)}));
  } catch (e) { /* 卡片不可用时忽略 */ }
}
function renderWatch() {
  const rows = new Map((saved.watchRows || []).map(r => [r.code, r]));
  const quotes = saved.quotes || {};
  $('watch-list').innerHTML = watch.map(w => {
    const r = rows.get(w.code) || {};
    const q = isHkCode(w.code) ? hkQuotes[w.code] : quotes[w.code];
    const s = isHkCode(w.code) ? hkLevels[w.code] : r.signal;
    const pct = q && q.previousClose > 0 ? (q.price - q.previousClose) / q.previousClose * 100 : r.pct;
    return '<article class="holding watch-item"><button type="button" class="stock-link watch-link" data-stock="'+w.code+'"><span class="stock-id"><b>'+escapeHtml(w.name)+'</b><small>'+w.code+'</small></span><span class="quote-column"><b class="price">'+(q?money(q.price):'—')+'</b><small>K 线 ›</small></span></button>'+
      '<div class="holding-meta"><div class="row meta"><span>当日 '+(pct == null ? '—' : (pct>=0?'+':'')+pct.toFixed(2)+'%')+'</span><span>'+(q?'行情 '+escapeHtml(q.stamp):'等待行情')+'</span></div></div>'+
      (s?'<p class="signal-line">'+escapeHtml(s.signal)+' · 买入 '+s.buy+'　止损 '+s.sl+'　止盈 '+s.tp+'</p>':'<p class="muted">策略数据待更新</p>')+
      '<div class="card-actions"><button data-remove-watch="'+w.code+'">移出自选</button></div></article>';
  }).join('') || '<p class="empty">暂无自选股</p>';
}
function renderPendingGrid() {
  $('pending-grid').innerHTML = pendingGrid.filter(p => p.status === 'pending').map(p =>
    '<div class="card"><div><b>'+escapeHtml(p.name)+'</b> <small>'+p.code+'</small> · '+(p.action==='BUY'?'买入':'卖出')+' '+(p.grid>=0?'+':'')+p.grid+' 格</div>'+
    '<p class="muted">'+escapeHtml(p.text || '')+'</p>'+
    '<div class="card-actions"><button data-confirm-grid="'+p.id+'">核对实际成交</button><button data-dismiss-grid="'+p.id+'">忽略</button></div></div>'
  ).join('') || '<p class="empty">暂无待确认的网格提醒</p>';
}
function renderTrades() {
  const summary = Core.monthlySummary(trades);
  $('monthly-summary').innerHTML = summary.slice(0, 12).map(m =>
    '<div class="notice"><small>'+m.month+'</small><div>成交 '+m.tradeCount+' 笔（买 '+m.buyCount+' / 卖 '+m.sellCount+'）· 已实现 '+
    money(m.realized)+' 元 · 费用 '+money(m.fees)+' 元 · 卖出胜率 '+(m.sellCount ? (m.winRate*100).toFixed(0)+'%' : '—')+'</div></div>'
  ).join('') || '<p class="empty">暂无月度汇总</p>';
  $('trade-list').innerHTML = trades.slice(0, 100).map(t =>
    '<div class="notice trade-'+(t.action==='BUY'?'buy':'sell')+'"><small>'+escapeHtml(t.at)+'</small><div><b class="trade-action">'+(t.action==='BUY'?'买入':'卖出')+'</b> '+escapeHtml(t.name)+' '+t.code+' · '+t.shares+' 股 @ '+t.price+
    (t.gridId ? ' · 提醒 '+money(t.signalPrice)+' 元 × '+t.signalShares+' 股' : '')+' · 费用 '+money(t.fee || 0)+(t.realized ? ' · 已实现 '+money(t.realized) : '')+(t.note ? ' · '+escapeHtml(t.note) : '')+(t.grid != null ? ' · 网格 '+t.grid : '')+'</div></div>'
  ).join('') || '<p class="empty">暂无交易流水</p>';
}
function targetLabel(t) {
  const unit = isHkCode(t.code) ? ' 港元' : ' 元';
  const base = t.direction === 'trail'
    ? escapeHtml(t.name)+' · 高点回落 '+t.pct+'%（激活价 '+t.price+unit+'）'
    : escapeHtml(t.name)+' · '+(t.direction==='up'?'≥ ':'≤ ')+t.price+unit;
  return base + (t.expires ? ' · 至 '+escapeHtml(t.expires) : '') + (t.repeat ? ' · 每日重复' : '');
}
function renderTargets() {
  const targets = saved.targets || [];
  function list(items) {
    return items.map(t => '<div class="target-row"><span>'+targetLabel(t)+'</span>'+
      '<button data-remove-target="'+t.code+'-'+t.direction+'">删除</button></div>').join('');
  }
  $('all-targets').innerHTML = list(targets) || '<p class="empty">暂无提醒，可在个股详情中设置。</p>';
  $('stock-targets').innerHTML = list(targets.filter(t => t.code === $('stock-code').textContent));
}
function saveTargets(targets) {
  const updated = {...saved, targets};
  localStorage.setItem('monitor', JSON.stringify(updated));
  saved = updated;
  render(saved);
  renderTargets();
}
$('target-form').onsubmit = event => {
  event.preventDefault();
  const code = $('stock-code').textContent, name = $('stock-name').textContent;
  const direction = $('target-direction').value, price = $('target-price').valueAsNumber;
  if (!Number.isFinite(price) || price <= 0) return;
  const entry = {code, name, direction, price};
  if (direction === 'trail') {
    const pct = $('target-pct').valueAsNumber;
    if (!Number.isFinite(pct) || pct <= 0 || pct >= 100) { $('target-feedback').textContent = '回落幅度必须在 0-100% 之间。'; return; }
    entry.pct = pct;
  }
  const expires = $('target-expires').value;
  if (expires) entry.expires = expires;
  if ($('target-repeat').checked) entry.repeat = true;
  const state = {...saved.targetState};
  delete state[code+'-'+direction];
  saved.targetState = state;
  const others = (saved.targets || []).filter(t => t.code !== code || t.direction !== direction);
  saveTargets([...others, entry]);
  $('target-price').value = ''; $('target-pct').value = ''; $('target-expires').value = ''; $('target-repeat').checked = false;
  $('target-feedback').textContent = '已保存，等待有效行情。';
  if (engine && py) refresh();
};
for (const id of ['all-targets','stock-targets']) {
  $(id).onclick = event => {
    const button = event.target.closest('[data-remove-target]');
    if (!button) return;
    saveTargets(saved.targets.filter(t => t.code+'-'+t.direction !== button.dataset.removeTarget));
    $('target-feedback').textContent = '已删除提醒。';
  };
}
function evaluateTargets(targets, quotes, liveCodes, options) {
  return Core.evaluateTargets(targets, quotes, liveCodes, options);
}
async function bars(code, full) {
  const id = symbol(code);
  return Promise.all([request('api/'+(full?'history':'bars')+'/'+id), request('api/shares/'+id)]);
}
const soundSetting = $('alert-sound');
const alertTone = $('alert-tone');
soundSetting.checked = localStorage.getItem('alert-sound') !== 'off';
soundSetting.onchange = () => {
  localStorage.setItem('alert-sound', soundSetting.checked ? 'on' : 'off');
  if (!soundSetting.checked) alertTone.pause();
};
const openExitTypes = new Set();
function showPriceAlerts(messages, preview = false, exitTypes = []) {
  if (!messages.length) return;
  const dialog = $('price-alert');
  const list = $('price-alert-list');
  if (!dialog.open || dialog.dataset.preview !== String(preview)) {
    list.replaceChildren();
    openExitTypes.clear();
  }
  dialog.dataset.preview = String(preview);
  for (const type of exitTypes) openExitTypes.add(type);
  const types = ['止损', '止盈'].filter(type => openExitTypes.has(type));
  $('price-alert-title').textContent = (types.length ? '持仓' + types.join('、') + '提醒' : '到价提醒') + (preview ? '预览' : '');
  for (const message of messages) {
    const item = document.createElement('li');
    item.textContent = message;
    list.appendChild(item);
  }
  if (!dialog.open) dialog.showModal();
  $('tone-error').hidden = true;
  if (soundSetting.checked) {
    alertTone.currentTime = 0;
    alertTone.play().catch(error => {
      if (error.name !== 'AbortError') $('tone-error').hidden = false;
    });
  }
}
$('dismiss-alert').onclick = () => $('price-alert').close();
$('preview-alert').onclick = () => showPriceAlerts([
  '示例持仓 A · 止损提醒：现价 9.00 元，止损价 9.00 元',
  '示例持仓 B · 止盈提醒：现价 12.00 元，止盈价 12.00 元',
  '示例 · 网格买入：现价 10.00 元，目标 10.00 元',
  '示例 · 网格卖出：现价 11.00 元，目标 11.00 元'
], true, ['止损','止盈']);

function drainBackground() {
  if (typeof notices === 'undefined') return [];
  try {
    const items = JSON.parse(notices.drainReports() || '[]');
    return Array.isArray(items) ? items.map(r => ({at: r.at, text: r.text})) : [];
  } catch (e) { return []; }
}
// 前后台可能同时检测到同一次触价，两边使用同一去重窗口。
const recentExitPopups = new Map();
function exitPopupAllowed(code,type,at) {
  const key = code+'-'+type;
  const stamp = Date.parse(at.replace(' ','T')+'+08:00');
  const last = recentExitPopups.get(key);
  if (last != null && Math.abs(stamp-last)<1800000) return false;
  recentExitPopups.set(key,stamp);
  return true;
}
function showBackgroundReports() {
  if (document.hidden) return;
  const records = drainBackground();
  if (!records.length) return;
  saved.events = [...records,...saved.events].slice(0,200);
  write('monitor',saved);
  const messages = [], types = [];
  for (const record of records) {
    if (/ \d{5} · (?:网格买入|网格卖出|买入提醒|自定义到价|回落止盈)/.test(record.text) || / · (?:冲高回落|探底拉升)（1 分钟）| · 网格盘中触价 · /.test(record.text)) {
      messages.push(record.at + ' · ' + record.text);
      continue;
    }
    const match = record.text.match(/ (\d{5,6}) · (止损|止盈)提醒：/);
    if (match && exitPopupAllowed(match[1],match[2],record.at)) {
      types.push(match[2]); messages.push(record.at+' · '+record.text);
    }
  }
  showPriceAlerts(messages,false,types);
}
function syncWatchToEngine() {
  if (!py) return;
  try { py.globals.get('set_watchlist')(JSON.stringify(watch.filter(w=>!isHkCode(w.code)))); } catch (e) { console.warn(String(e)); }
}
function writeConfigOverride(cfg) {
  configOverride = cfg;
  if (cfg) localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
  else localStorage.removeItem(CFG_KEY);
}
async function loadConfig() {
  const base = JSON.parse(await request('config.json'));
  return Core.mergeConfig(base, configOverride);
}
async function applyConfig() {
  const previous = config;
  config = await loadConfig();
  if (typeof notices !== 'undefined' && typeof notices.setRules === 'function') {
    notices.setRules(JSON.stringify({day:cnDay(),tradingDay:false,signals:[],grid:[],targets:[]}));
  }
  py.globals.get('initialize')(JSON.stringify(config), saved.state ? JSON.stringify(saved.state) : '');
  if (JSON.stringify(previous?.portfolio) !== JSON.stringify(config.portfolio)) {
    const portfolio = JSON.parse(py.globals.get('portfolio_valuation')(JSON.stringify(saved.quotes || {})));
    saved = {...saved, portfolio};
    write('monitor', saved);
  }
  py.runPython('signals.clear()');
  saved.levelTimes={};
  levels.clear(); levelsDay = '';
  renderConfig(config);
  render(saved);
  if (engine) await Promise.all([refresh(),refreshHkQuotes()]);
}
function maybeSnapshot(tradingDay) {
  if (!tradingDay || cnTime() < '15:05:00') return;
  const day = cnDay();
  saveSnapshot(day);
}
function saveSnapshot(day) {
  const snap = Core.computeSnapshot({day, portfolio: saved.portfolio, quotes: saved.quotes || {},
    trades, opening:openingFor(saved,day), state: saved.state || {}, events: saved.events || [], scanner: scanner && scanner.day === day ? scanner : null, watch});
  if (!snap) return false;
  if (!(saved.marketDay===day && saved.tradingDay && cnTime()>='15:00:00')) delete snap.closingShares;
  snapshots = Core.upsertSnapshot(snapshots, snap);
  write(SNAP_KEY, snapshots);
  renderStats();
  return true;
}
function renderRisk() {
  const risk = Core.riskOverview(saved.portfolio, snapshots, config?.grid || {});
  const hkCount = (config?.hkPortfolio || []).filter(r=>r.shares>0).length;
  $('risk-overview').innerHTML = saved.portfolio
    ? '<div class="stat-grid">'+
      '<div class="stat"><small>持仓数量</small><b>'+(risk.holdings+hkCount)+' 只</b><small>A 股 '+risk.holdings+' 只 · 港股 '+hkCount+' 只</small></div>'+
      '<div class="stat"><small>A 股第一大占比</small><b>'+risk.top1Pct+'%</b></div>'+
      '<div class="stat"><small>A 股前三大占比</small><b>'+risk.top3Pct+'%</b></div>'+
      '<div class="stat"><small>收益最大回撤</small><b>'+risk.maxDrawdownPct+'%</b></div>'+
      '<div class="stat"><small>网格占用资金</small><b>'+money(risk.gridCapital)+' 元</b></div>'+
      '<div class="stat"><small>占持仓市值</small><b>'+risk.gridCapitalPct+'%</b></div>'+
      '</div>'
    : '<p class="empty">等待行情</p>';
}
function renderStats() {
  const latest = snapshots[snapshots.length - 1];
  renderRisk();
  $('stats-summary').textContent = latest ? Core.summaryText(latest) : '暂无收盘快照';
  $('snapshot-list').innerHTML = [...snapshots].reverse().slice(0, 30).map(s =>
    '<div class="notice"><small>'+s.day+'</small><div>'+escapeHtml(Core.summaryText(s))+'<div class="card-actions"><button data-delete-snapshot="'+s.day+'">删除</button></div></div></div>'
  ).join('') || '<p class="empty">暂无快照</p>';
  drawEquity();
}
function drawEquity() {
  const canvas = $('equity');
  const ctx = canvas.getContext('2d');
  const width = canvas.clientWidth || 320, height = canvas.clientHeight || 170;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  if (!snapshots.length) { $('equity-status').textContent = '暂无快照'; return; }
  const pad = 18, bottom = 22;
  const values = snapshots.flatMap(s => [s.total_value, s.total_cost].filter(Number.isFinite));
  if (!values.length) { $('equity-status').textContent = '快照缺少市值数据'; return; }
  const high = Math.max(...values), low = Math.min(...values);
  const span = high - low || Math.max(high * 0.01, 1);
  const top = high + span * 0.1, floor = low - span * 0.1;
  const x = i => pad + (snapshots.length === 1 ? (width - 2*pad) / 2 : (width - 2*pad) * i / (snapshots.length - 1));
  const y = v => pad + (top - v) / (top - floor) * (height - pad - bottom);
  ctx.save();
  ctx.strokeStyle = '#E4EAE4'; ctx.lineWidth = 1; ctx.setLineDash([2, 4]);
  for (let i = 1; i <= 2; i++) {
    const gy = pad + (height - pad - bottom) * i / 3;
    ctx.beginPath(); ctx.moveTo(pad, gy); ctx.lineTo(width - pad, gy); ctx.stroke();
  }
  ctx.restore();
  const valuePoints = snapshots.map((s, i) => [x(i), Number(s.total_value)]).filter(p => Number.isFinite(p[1]));
  if (valuePoints.length > 1) {
    const grad = ctx.createLinearGradient(0, pad, 0, height - bottom);
    grad.addColorStop(0, 'rgba(31,107,86,.20)');
    grad.addColorStop(1, 'rgba(31,107,86,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(valuePoints[0][0], height - bottom);
    valuePoints.forEach(([px, v]) => ctx.lineTo(px, y(v)));
    ctx.lineTo(valuePoints[valuePoints.length - 1][0], height - bottom);
    ctx.closePath();
    ctx.fill();
  }
  const line = (key, color, dash) => {
    ctx.strokeStyle = color; ctx.lineWidth = dash ? 1.2 : 1.8; ctx.setLineDash(dash || []); ctx.beginPath();
    let started = false;
    snapshots.forEach((s, i) => { const v = Number(s[key]); if (!Number.isFinite(v)) return;
      if (!started) { ctx.moveTo(x(i), y(v)); started = true; } else ctx.lineTo(x(i), y(v)); });
    ctx.stroke();
    ctx.setLineDash([]);
  };
  line('total_cost', '#9FB2A8', [4, 4]);
  line('total_value', '#1F6B56');
  const lastSnap = snapshots[snapshots.length - 1];
  if (Number.isFinite(Number(lastSnap.total_value))) {
    const lx = x(snapshots.length - 1), ly = y(Number(lastSnap.total_value));
    ctx.fillStyle = '#FCFDFB'; ctx.beginPath(); ctx.arc(lx, ly, 4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#1F6B56'; ctx.beginPath(); ctx.arc(lx, ly, 2.4, 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = '#7F8F87'; ctx.font = '11px "HarmonyOS Sans SC", system-ui, sans-serif';
  ctx.fillText(money(high), pad, 12);
  ctx.textAlign = 'right';
  ctx.fillText(snapshots[snapshots.length - 1].day.slice(5), width - pad, height - 5);
  ctx.textAlign = 'left';
  ctx.fillText(snapshots[0].day.slice(5), pad, height - 5);
  const latest = snapshots[snapshots.length - 1];
  $('equity-status').textContent = '共 ' + snapshots.length + ' 个交易日 · 最新市值 ' + money(latest.total_value) + ' 元 · 成本 ' + money(latest.total_cost) + ' 元';
}
function renderScanHistory() {
  const diff = Core.scanDiff(scanHistory);
  const latestDay = scanHistory.length ? scanHistory[scanHistory.length - 1].day : '';
  renderTracking();
  $('scan-history').innerHTML = [...scanHistory].reverse().slice(0, 30).map(h => {
    const picks = (h.picks || []).map(p => {
      const d = h.day === latestDay ? diff[p.code] : null;
      const badge = d ? (d.streak > 1 ? '<span class="badge">连续 '+d.streak+' 日</span>' : '<span class="badge new">新入选</span>') : '';
      return '<p>'+escapeHtml(p.name || p.code)+' '+p.code+badge+(p.buy_price != null ? ' · 买入 '+money(p.buy_price)+' · 止损 '+money(p.stop_loss)+' · 止盈 '+money(p.take_profit) : '')+'</p>';
    }).join('');
    return '<div class="card"><b>'+h.day+'</b> <small class="muted">命中 '+((h.picks||[]).length)+' 只</small>'+(picks || '<p class="muted">无命中</p>')+'</div>';
  }).join('') || '<p class="empty">暂无历史扫描记录</p>';
}

async function refresh() {
  if (busy || !py || !config) return;
  showBackgroundReports();
  const refreshConfig = config;
  busy=true; $('refresh').disabled=true;
  try {
    const day=cnDay();
    if (levelsDay!==day) { levels.clear(); py.runPython('signals.clear()'); levelsDay=day; }
    if (saved.pctState) { try { py.globals.get('set_pct_state')(JSON.stringify(saved.pctState)); } catch (e) {} }
    const stocks=config.portfolio.filter(x=>x.shares>0);
    const all=[...stocks.map(s=>({code:s.code,name:s.name,href:true})), ...watch.filter(w=>!isHkCode(w.code) && !stocks.some(s=>s.code===w.code)).map(w=>({code:w.code,name:w.name}))];
    const quoteCodes = new Set(all.map(s=>s.code));
    for (const t of trades) if (t.at.startsWith(day)) quoteCodes.add(t.code);
    if (!quoteCodes.size) { $('status').textContent='暂无持仓或自选，请先在配置页添加'; return; }
    const quotes={};
    for (const batch of Core.chunk([...quoteCodes].map(symbol), 20)) {
      Object.assign(quotes, parseQuotes(await request('api/quote/'+batch.join(','),'gbk')));
    }
    if (!Object.keys(quotes).length) throw Error('行情源尚未返回有效报价');
    $('status').textContent='正在更新持仓与策略点位…';
    const levelTimes = {...saved.levelTimes};
    const missing = all.filter(s=>!levels.has(s.code));
    for (let offset=0; offset<missing.length; offset+=2) {
      await Promise.all(missing.slice(offset,offset+2).map(async s=>{
      try {
        const [daily,cap]=await bars(s.code,false);
        if (config===refreshConfig && engine.analyze(s.code,s.name,daily,cap,quotes[s.code]?.price||0)) {
          levels.add(s.code); levelTimes[s.code]=day+' '+cnTime();
        } else delete levelTimes[s.code];
      } catch (error) { delete levelTimes[s.code]; console.warn('K线',s.code,String(error)); }
      }));
    }
    if (config !== refreshConfig) return;
    const result=JSON.parse(engine.tick(JSON.stringify(quotes)));
    const custom=evaluateTargets(saved.targets || [], quotes, result.liveCodes||[], {day, state:saved.targetState});
    const at=day+' '+cnTime();
    const events=[...custom.messages,...result.alerts].map(text=>({at,text}));
    pendingGrid=Core.mergePendingGrid(pendingGrid, result.gridEvents||[], at);
    write(PENDING_KEY, pendingGrid);
    const tradingDay=!py.runPython('is_holiday()');
    const updated={marketDay:day,tradingDay,previousDay:result.previousDay,liveCodes:result.liveCodes,levelTimes,targets:custom.pending,targetState:custom.state,state:result.state,pctState:result.pctState,portfolio:result.portfolio,quotes,watchRows:result.watch,events:[...events,...saved.events].slice(0,200)};
    localStorage.setItem('monitor',JSON.stringify(updated)); saved=updated;
    document.dispatchEvent(new Event('quotes-updated'));
    const exitTypes = [];
    const messages = result.priceAlerts.filter(text=>{
      const match = text.match(/^⚠️ (止损|止盈)提醒 (\d{6}) /);
      if (!match) return true;
      if (!exitPopupAllowed(match[2],match[1],at)) return false;
      exitTypes.push(match[1]); return true;
    });
    showPriceAlerts([...custom.messages,...messages],false,exitTypes);
    if (events.length && typeof notices!=='undefined') notices.publish(events.map(e=>e.text).join('；').slice(0,450));
    if (typeof notices!=='undefined') {
      const rules = Core.buildRules({tick:result, config, targets:(saved.targets||[]).filter(t=>!isHkCode(t.code)), tradingDay, day});
      rules.briefs = briefPlan(day, tradingDay, result);
      notices.setRules(JSON.stringify(rules));
    }
    render(saved);
    if (result.warnings?.length) { $('warnings').hidden=false; $('warnings').textContent=result.warnings.join('；'); }
    else $('warnings').hidden=true;
    maybeSnapshot(tradingDay);
    $('status').textContent=(result.active?'交易时段 · 前台每 60 秒刷新':'休市时段')+'　报价 '+Object.keys(quotes).length+'/'+quoteCodes.size+'　策略 '+levels.size+'/'+all.length+'　'+cnTime();
  } catch(e) { render(saved); $('status').textContent='刷新失败 · '+String(e.message||e)+(saved.portfolio?' · 显示上次结果':''); }
  finally {
    busy=false;
    $('refresh').disabled=false;
    if (config !== refreshConfig) void refresh();
  }
}
function showScan() {
  if (!scanner) { renderScanHistory(); return; }
  $('export').hidden = scanner.index === 0;
  $('progress').textContent=scanner.day+'　已扫描 '+scanner.index+'/'+pool.length+'　买入信号 '+scanner.picks.length+'　请求失败 '+scanner.errors;
  $('results').innerHTML=scanner.picks.map(r=>'<p>'+escapeHtml(r.name)+' '+r.code+' · 买入 '+money(r.buy_price)+' · 止损 '+money(r.stop_loss)+' · 止盈 '+money(r.take_profit)+'</p>').join('');
  renderScanHistory();
}
async function scanDay() {
  if (scanRunning) {stopScan=true; return;}
  if (!py || !pool) return;
  const day=cnDay();
  if (cnTime()<'15:00:00' || py.runPython('is_holiday()')) { $('progress').textContent='请在交易日收盘后扫描。';return; }
  if (!scanner || scanner.day!==day) scanner={day,index:0,errors:0,picks:[],hits:[]};
  if (scanner.index>=pool.length) return;
  scanRunning=true;stopScan=false;$('scanButton').textContent='暂停扫描';
  try {
    while(!stopScan && !document.hidden && scanner.index<pool.length) {
      const batch=pool.slice(scanner.index,scanner.index+4);
      const hits=await Promise.all(batch.map(async ([code,name])=>{
        try {
          const [daily,cap]=await bars(code,true);
          return JSON.parse(engine.scan(code,name,daily,cap,day));
        } catch { scanner.errors++;return null; }
      }));
      scanner.hits.push(...hits.filter(Boolean));
      scanner.picks.push(...hits.filter(r=>r?.signal==='可买入')); scanner.index+=batch.length;
      localStorage.setItem(SCANNER_KEY,JSON.stringify(scanner));showScan();
      await new Promise(resolve=>setTimeout(resolve,200));
    }
  } finally {
    scanRunning=false;$('scanButton').textContent=scanner.index<pool.length?'继续扫描':'扫描完成';
    if (scanner.index>=pool.length) {
      scanHistory=Core.recordScanHistory(scanHistory, scanner.day, scanner.picks);
      write(SCANH_KEY, scanHistory);
      renderScanHistory();
    }
  }
}

/* ---------- 导航 ---------- */
document.querySelectorAll('nav button').forEach(button=>button.onclick=()=>{
  document.querySelectorAll('nav button').forEach(b=>{b.setAttribute('aria-pressed',b===button);$(b.dataset.page).hidden=b!==button;});
  if (button.dataset.page === 'stats') drawEquity();
});

/* ---------- 股票搜索联想 ---------- */
function fillStockOptions(query) {
  if (!pool) return;
  const list = Core.searchStocks(pool, query, 8);
  $('stock-options').innerHTML = list.map(r => '<option value="'+r.code+'">'+escapeHtml(r.name)+'</option>').join('');
}
function resolveCode(value) {
  const v = String(value || '').trim();
  if (/^\d{6}$/.test(v)) return v;
  if (!pool || !v) return v;
  const hit = Core.searchStocks(pool, v, 8).find(r => String(r.name).normalize('NFKC').toUpperCase() === v.normalize('NFKC').toUpperCase());
  return hit ? hit.code : v;
}
for (const id of ['watch-code', 'holding-code', 'trade-code']) {
  const input = $(id);
  if (input && input.addEventListener) {
    input.addEventListener('input', () => fillStockOptions(input.value));
    input.addEventListener('change', () => { const code = resolveCode(input.value); if (/^\d{6}$/.test(code)) input.value = code; });
  }
}

/* ---------- 自选股 ---------- */
$('watch-form').onsubmit = async event => {
  event.preventDefault();
  const res = Core.addWatch(watch, resolveCode($('watch-code').value), $('watch-name').value);
  if (!res.ok) { $('watch-feedback').textContent = res.error; return; }
  watch = res.list; write(WATCH_KEY, watch);
  $('watch-code').value = ''; $('watch-name').value = '';
  $('watch-feedback').textContent = '已添加自选股。';
  syncWatchToEngine();
  renderWatch();
  if (engine && py) await refresh();
};
$('watch-list').onclick = async event => {
  const remove = event.target.closest('[data-remove-watch]');
  if (remove) {
    watch = Core.removeWatch(watch, remove.dataset.removeWatch);
    write(WATCH_KEY, watch);
    syncWatchToEngine();
    renderWatch();
    $('watch-feedback').textContent = '已移出自选。';
    return;
  }
};
function toggleWatch(code, name) {
  if (watch.some(w => w.code === code)) {
    watch = Core.removeWatch(watch, code);
    write(WATCH_KEY, watch);
    $('target-feedback').textContent = '已移出自选。';
  } else {
    const res = Core.addWatch(watch, code, name);
    if (!res.ok) { $('target-feedback').textContent = res.error; return; }
    watch = res.list; write(WATCH_KEY, watch);
    $('target-feedback').textContent = '已加入自选。';
  }
  syncWatchToEngine();
  renderWatch();
  if (engine && py) refresh();
}

/* ---------- 待确认网格 / 手动交易 ---------- */
let editingGridId = null;
function clearGridSelection() {
  editingGridId = null;
  $('trade-code').readOnly = false;
  $('trade-action').disabled = false;
  $('trade-heading').textContent = '补录今日实际成交';
  $('cancel-grid-fill').hidden = true;
}
$('cancel-grid-fill').onclick = () => {
  clearGridSelection(); $('trade-form').reset();
};
function recordTrade(trade, gridItem) {
  const day = cnDay();
  const res = Core.applyTrade((configOverride || config)?.portfolio || [], {...trade,day});
  if (!res.ok) return res;
  const at = day+' '+cnTime();
  const entry = {at,...trade,name:res.row.name,realized:res.realized};
  if (gridItem) Object.assign(entry,{grid:gridItem.grid,gridId:gridItem.id,signalPrice:gridItem.price,signalShares:gridItem.shares});
  const commit = {
    config:{hkPortfolio:config.hkPortfolio,calendar:config.calendar,portfolio:res.portfolio,grid:config.grid || {},halfDays:config.halfDays || []},
    trades:[entry,...trades],
    pending:gridItem ? pendingGrid.filter(p=>p.id!==gridItem.id) : pendingGrid
  };
  write('pending-fill-commit',commit);
  finishFill(commit);
  configOverride=commit.config; trades=commit.trades; pendingGrid=commit.pending;
  return res;
}
$('pending-grid').onclick = async event => {
  const confirm = event.target.closest('[data-confirm-grid]');
  const dismiss = event.target.closest('[data-dismiss-grid]');
  if (dismiss) {
    if (editingGridId===dismiss.dataset.dismissGrid) $('cancel-grid-fill').onclick();
    pendingGrid = pendingGrid.filter(p => p.id !== dismiss.dataset.dismissGrid);
    write(PENDING_KEY, pendingGrid); renderPendingGrid(); return;
  }
  if (!confirm) return;
  const item = pendingGrid.find(p => p.id === confirm.dataset.confirmGrid);
  if (!item) return;
  editingGridId = item.id;
  $('trade-heading').textContent = '核对今日实际成交 · '+item.name;
  $('trade-code').value = item.code; $('trade-code').readOnly = true;
  $('trade-action').value = item.action; $('trade-action').disabled = true;
  $('trade-price').value = item.price; $('trade-shares').value = item.shares;
  $('trade-fee').value = 0; $('trade-note').value = '';
  $('cancel-grid-fill').hidden = false;
  $('trade-price').focus();

};
$('trade-form').onsubmit = async event => {
  event.preventDefault();
  const code = resolveCode($('trade-code').value);
  const known = config?.portfolio.find(r => r.code === code)?.name || pool?.find(r => r[0] === code)?.[1] || saved.portfolio?.stocks?.find(r => r.code === code)?.name || code;
  const gridItem = editingGridId ? pendingGrid.find(p=>p.id===editingGridId) : null;
  if (editingGridId && !gridItem) { $('trade-feedback').textContent='此提醒已处理'; clearGridSelection(); return; }
  const res = recordTrade({code, action: $('trade-action').value, price: $('trade-price').valueAsNumber,
    shares: $('trade-shares').valueAsNumber, fee:$('trade-fee').valueAsNumber, note: $('trade-note').value.trim(), name: known},gridItem);
  if (!res.ok) { $('trade-feedback').textContent = '记入失败 · ' + res.error; return; }
  $('trade-feedback').textContent = '已记入交易：' + res.row.name + ' ' + res.row.shares + ' 股 · 成本 ' + res.row.cost;
  clearGridSelection(); $('trade-form').reset();
  renderPendingGrid();
  renderTrades();
  await applyConfig();
};

/* ---------- 配置编辑 ---------- */
function configRowHtml(r) {
  return '<div class="config-row" data-code="'+r.code+'">'+
    '<label>代码<input value="'+escapeHtml(r.code)+'" disabled></label>'+
    '<label>名称<input data-f="name" value="'+escapeHtml(r.name)+'"></label>'+
    '<label>股数<input data-f="shares" type="number" inputmode="numeric" min="0" step="1" value="'+r.shares+'"></label>'+
    '<label>今日可卖<input data-f="available" data-day="'+cnDay()+'" type="number" min="0" step="1" placeholder="待核对" value="'+(Core.sellableShares(r,cnDay()) ?? '')+'"></label>'+
    '<label>成本<input data-f="cost" type="number" inputmode="decimal" min="0.001" step="0.001" value="'+r.cost+'"></label>'+
    '<button data-delete-holding="'+r.code+'">删除</button></div>';
}
function gridRowHtml(code, g) {
  return '<div class="config-row" data-grid="'+code+'">'+
    '<label>'+code+' 基准价<input data-f="base_price" type="number" step="0.001" value="'+g.base_price+'"></label>'+
    '<label>步长%<input data-f="step_pct" type="number" step="0.001" value="'+g.step_pct+'"></label>'+
    '<label>每格股数<input data-f="shares_per_grid" type="number" step="1" value="'+g.shares_per_grid+'"></label>'+
    '<label>最大买入格<input data-f="max_buy_grid" type="number" step="1" value="'+g.max_buy_grid+'"></label>'+
    '<label>最大卖出格<input data-f="max_sell_grid" type="number" step="1" value="'+g.max_sell_grid+'"></label>'+
    '<label>动态步长<input data-f="step_dynamic" type="checkbox" '+(g.step_dynamic?'checked':'')+'></label>'+
    '<button data-delete-grid="'+code+'">删除网格</button></div>';
}
function renderConfig(cfg) {
  if (!cfg) return;
  $('calendar-holidays').value = (cfg.calendar?.holidays || []).join('\n');
  $('calendar-workdays').value = (cfg.calendar?.workdays || []).join('\n');
  $('config-portfolio').innerHTML = [...cfg.portfolio,...(cfg.hkPortfolio||[])].map(configRowHtml).join('') || '<p class="empty">暂无持仓</p>';
  $('config-grid').innerHTML = cfg.portfolio.map(r => {
    const g = cfg.grid?.[r.code];
    return g ? gridRowHtml(r.code, g) : '<div class="config-row wide" data-empty-grid="'+r.code+'"><span>'+escapeHtml(r.name)+' '+r.code+' 未配置网格</span><button data-add-grid="'+r.code+'">添加网格</button></div>';
  }).join('') || '';
}
function readConfigForm() {
  const portfolio = [...document.querySelectorAll('#config-portfolio .config-row[data-code]')].map(row => ({
    code: row.dataset.code,
    name: row.querySelector('[data-f="name"]').value.trim(),
    ...(row.querySelector('[data-f="available"]').value !== '' ? {available:row.querySelector('[data-f="available"]').valueAsNumber,availableDay:row.querySelector('[data-f="available"]').dataset?.day || cnDay()} : {}),
    shares: Number(row.querySelector('[data-f="shares"]').value),
    cost: Number(row.querySelector('[data-f="cost"]').value),
  }));
  const grid = {};
  document.querySelectorAll('#config-grid .config-row[data-grid]').forEach(row => {
    grid[row.dataset.grid] = {
      base_price: Number(row.querySelector('[data-f="base_price"]').value),
      step_pct: Number(row.querySelector('[data-f="step_pct"]').value),
      step_dynamic: row.querySelector('[data-f="step_dynamic"]').checked,
      shares_per_grid: Number(row.querySelector('[data-f="shares_per_grid"]').value),
      max_buy_grid: Number(row.querySelector('[data-f="max_buy_grid"]').value),
      max_sell_grid: Number(row.querySelector('[data-f="max_sell_grid"]').value),
    };
  });
  const lines = id => $('calendar-' + id).value.split(/[\s,，;；]+/).map(v => v.trim()).filter(Boolean);
  return {portfolio:portfolio.filter(r=>!isHkCode(r.code)), hkPortfolio:portfolio.filter(r=>isHkCode(r.code)), grid, halfDays: config?.halfDays || [],
    calendar: {holidays: lines('holidays'), workdays: lines('workdays')}};
}
async function commitConfig(cfg, okMessage) {
  const res = Core.validateConfig(cfg);
  if (!res.ok) { $('config-feedback').textContent = '保存失败 · ' + res.errors.join('；'); return false; }
  writeConfigOverride(res.config);
  await applyConfig();
  $('config-feedback').textContent = okMessage;
  return true;
}
$('config').onclick = async event => {
  const add = event.target.closest('[data-add-grid]');
  const delGrid = event.target.closest('[data-delete-grid]');
  const delHolding = event.target.closest('[data-delete-holding]');
  if (!add && !delGrid && !delHolding) return;
  const cfg = readConfigForm();
  if (add) {
    const code = add.dataset.addGrid;
    const row = cfg.portfolio.find(r => r.code === code);
    const q = saved.quotes?.[code];
    const base = q?.price || row?.cost || 10;
    cfg.grid[code] = {base_price: Number(base.toFixed(3)), step_pct: 3, step_dynamic: false, shares_per_grid: 100, max_buy_grid: 2, max_sell_grid: 2};
  } else if (delGrid) {
    delete cfg.grid[delGrid.dataset.deleteGrid];
  } else if (delHolding) {
    const code = delHolding.dataset.deleteHolding;
    cfg.portfolio = cfg.portfolio.filter(r => r.code !== code);
    cfg.hkPortfolio = cfg.hkPortfolio.filter(r=>r.code!==code);
    delete cfg.grid[code];
  }
  renderConfig(cfg);
  $('config-feedback').textContent = '尚未保存，点击“保存配置”生效。';
};
$('holding-form').onsubmit = event => {
  event.preventDefault();
  const cfg = readConfigForm();
  const code = resolveCode($('holding-code').value);
  if (!/^\d{5,6}$/.test(code)) { $('config-feedback').textContent='请输入 5 位港股或 6 位 A 股代码'; return; }
  const holdings = isHkCode(code) ? cfg.hkPortfolio : cfg.portfolio;
  if (holdings.some(r => r.code === code)) { $('config-feedback').textContent = '保存失败 · ' + code + ' 已在持仓中'; return; }
  holdings.push({code, name: $('holding-name').value.trim(), shares: Number($('holding-shares').value), cost: Number($('holding-cost').value)});
  renderConfig(cfg);
  $('holding-code').value = ''; $('holding-name').value = ''; $('holding-shares').value = ''; $('holding-cost').value = '';
  $('config-feedback').textContent = '已添加到列表，点击“保存配置”生效。';
};
$('save-config').onclick = async () => { await commitConfig(readConfigForm(), '配置已保存并生效。'); };
$('reset-config').onclick = async () => {
  writeConfigOverride(null);
  await applyConfig();
  $('config-feedback').textContent = '已恢复安装包默认配置。';
};

$('pick-holdings').onclick = async () => {
  const button = $('pick-holdings'), feedback = $('image-feedback');
  button.disabled = true;
  feedback.textContent = '请选择带表头的持仓截图。';
  try {
    if (typeof notices === 'undefined' || !notices.pickHoldingsImage) throw Error('当前设备不支持截图识别');
    const result = await notices.pickHoldingsImage();
    if (!result) { feedback.textContent = '已取消选择'; return; }
    const cfg = readConfigForm();
    const {rows, skipped} = Core.readHoldingsImage(JSON.parse(result), [...pool, ...cfg.portfolio.map(r=>[r.code,r.name])]);
    $('image-skipped').textContent = skipped.map(r=>r.name+'（'+r.reason+'）').join('、');
    $('image-rows').innerHTML = rows.map(r=>{
      const current = cfg.portfolio.find(p=>p.code===r.code);
      return '<div class="config-row wide" data-import-code="'+r.code+'"><label><span><input type="checkbox" data-select checked> '+
        escapeHtml(r.name)+' '+r.code+'</span></label><small>'+(current?'原持仓 '+current.shares+' 股，成本 '+current.cost:'新增持仓')+
        '</small><label>截图持仓（股）<input data-shares type="number" min="0" step="1" value="'+r.shares+'"></label>'+
        '<label>截图可卖（股）<input data-available type="number" min="0" step="1" placeholder="待核对" value="'+(r.available ?? '')+'"></label>'+
        '<label>截图成本（元）<input data-cost type="number" min="0.001" step="0.001" value="'+r.cost+'"></label></div>';
    }).join('');
    const matched = new Set(rows.map(r=>r.code));
    const missing = cfg.portfolio.filter(r=>r.shares > 0 && !matched.has(r.code));
    $('image-missing').innerHTML = missing.length
      ? '<p>以下旧持仓未匹配到截图。若已清仓，勾选对应股票将股数更新为 0。</p>' +
        missing.map(r=>'<label><input type="checkbox" data-clear-code="'+r.code+'"> '+escapeHtml(r.name)+' '+r.code+' · 原持仓 '+r.shares+' 股</label>').join('')
      : '';
    $('image-day').value = cnDay();
    $('image-error').textContent = '';
    $('apply-image').disabled = !rows.length && !missing.length;
    feedback.textContent = '识别到 '+rows.length+' 只可导入持仓，另有 '+skipped.length+' 条需核对。';
    $('image-preview').showModal();
  } catch (e) { feedback.textContent = '识别失败 · '+String(e.message || e); }
  finally { button.disabled = false; }
};
$('cancel-image').onclick = () => $('image-preview').close();
$('apply-image').onclick = async () => {
  const cfg = readConfigForm();
  const selected = [...$('image-rows').querySelectorAll('[data-import-code]')].filter(el=>el.querySelector('[data-select]').checked);
  const cleared = [...$('image-missing').querySelectorAll('[data-clear-code]:checked')];
  if (!selected.length && !cleared.length) { $('image-error').textContent = '请至少勾选一只股票。'; return; }
  const day = $('image-day').value;
  if (!day || day>cnDay()) { $('image-error').textContent='请核对截图日期'; return; }
  for (const el of cleared) {
    const holding = cfg.portfolio.find(r=>r.code===el.dataset.clearCode);
    if (holding) Object.assign(holding,{shares:0,available:0,availableDay:day});
  }
  for (const el of selected) {
    const code = el.dataset.importCode;
    const existing = cfg.portfolio.find(p=>p.code===code);
    const shares = el.querySelector('[data-shares]').valueAsNumber, cost = el.querySelector('[data-cost]').valueAsNumber;
    if (!Number.isSafeInteger(shares) || shares<0 || !Number.isFinite(cost) || cost<=0) {
      $('image-error').textContent = code+' 的股数或成本无效。'; return;
    }
    const input = el.querySelector('[data-available]');
    const holding = existing || {code,name:pool.find(p=>p[0]===code)[1]};
    delete holding.available; delete holding.availableDay;
    if (input.value !== '') Object.assign(holding,{available:input.valueAsNumber,availableDay:day});
    Object.assign(holding,{shares,cost});
    if (!existing) cfg.portfolio.push(holding);
  }
  $('apply-image').disabled = true;
  try {
    if (!await commitConfig(cfg, '截图持仓已更新。')) {
      $('image-error').textContent = $('config-feedback').textContent; return;
    }
    $('image-preview').close();
    const count = cfg.portfolio.filter(r=>r.shares>0).length;
    $('image-feedback').textContent = '已更新 '+selected.length+' 只，确认清仓 '+cleared.length+' 只。当前 A 股持仓 '+count+' 只。';
  } catch (e) { $('image-error').textContent = String(e.message || e); }
  finally { $('apply-image').disabled = false; }
};

/* ---------- 备份与迁移 ---------- */
$('export-backup').onclick = async () => {
  const backup = Core.buildBackup({configOverride, hkGrids:Object.fromEntries(Object.entries(hkGrids).map(([c,g])=>[c,g?.cfg??null])), watch, targets: saved.targets || [], trades, snapshots,
    scanHistory, pendingGrid, state: saved.state, pctState: saved.pctState, events: saved.events || [],
    scanner: scanner || null, brokerTotals, scanTracking, briefFlags});
  const name = 'stock-monitor-backup-' + cnDay() + '.json';
  const text = JSON.stringify(backup, null, 2);
  if (typeof notices !== 'undefined') {
    const path = await notices.saveFile(name, text);
    $('backup-feedback').textContent = path ? '已导出 ' + name : '已取消导出';
  } else {
    $('backup-feedback').textContent = '当前环境不支持导出';
  }
};
$('import-backup').onclick = async () => {
  if (typeof notices === 'undefined') return;
  const text = await notices.pickFile();
  if (!text) { $('backup-feedback').textContent = '未选择文件或读取失败'; return; }
  const res = Core.parseBackup(text);
  if (!res.ok) { $('backup-feedback').textContent = '导入失败 · ' + res.errors.join('；'); return; }
  const d = res.data;
  if (d.configOverride) { configOverride = d.configOverride; write(CFG_KEY, configOverride); }
  if (d.hkGrids) {
    for (const code of Object.keys(hkGrids)) delete hkGrids[code];
    for (const [code,cfg] of Object.entries(d.hkGrids)) hkGrids[code]=cfg ? {cfg} : null;
    write('hk-grid-alerts',hkGrids);
  }
  if (d.brokerTotals) { for (const key of Object.keys(brokerTotals)) delete brokerTotals[key]; Object.assign(brokerTotals,d.brokerTotals); write('broker-pnl',brokerTotals); }
  if (d.watch) { watch = d.watch; write(WATCH_KEY, watch); syncWatchToEngine(); }
  if (d.targets) saved = {...saved, targets: d.targets};
  if (d.events) saved = {...saved, events: d.events};
  if (d.state) saved = {...saved, state: d.state};
  if (d.pctState) saved = {...saved, pctState: d.pctState};
  if (d.trades) { trades = d.trades; write(TRADES_KEY, trades); }
  if (d.snapshots) { snapshots = d.snapshots; write(SNAP_KEY, snapshots); }
  if (d.scanHistory) { scanHistory = d.scanHistory; write(SCANH_KEY, scanHistory); }
  if (d.pendingGrid) { pendingGrid = d.pendingGrid; write(PENDING_KEY, pendingGrid); }
  if (d.scanner) { scanner = d.scanner; write(SCANNER_KEY, scanner); }
  if (d.scanTracking) { scanTracking = d.scanTracking; write(TRACKING_KEY, scanTracking); }
  if (d.briefFlags) { briefFlags = Object.assign({premarket:false, noon:false, close:false}, d.briefFlags); write(BRIEF_KEY, briefFlags); }
  localStorage.setItem('monitor', JSON.stringify(saved));
  render(saved); renderStats(); renderScanHistory(); showScan();
  $('backup-feedback').textContent = '导入成功，正在应用配置…';
  try { await applyConfig(); $('backup-feedback').textContent = '导入成功，配置已生效。'; }
  catch (e) { $('backup-feedback').textContent = '导入完成，但应用配置失败 · ' + String(e.message || e); }
};

/* ---------- 定时简报 ---------- */
function briefPayload() {
  const p = saved.portfolio;
  return {day: cnDay(), totalValue: p?.total_value || 0, dayPnl: lastAttribution?.rows?.length ? lastAttribution.total : null,
    totalProfit: p?.total_profit || 0, gridProfit: Object.values(saved.state || {}).reduce((n,x)=>n+(Number(x?.total_profit)||0),0),
    alerts: (saved.events || []).filter(e => String(e.at || '').startsWith(cnDay())).length,
    watchCount: watch.length, pendingGrid: pendingGrid.filter(x=>x.status==='pending').length,
    scanPicks: scanner && scanner.day === cnDay() ? scanner.picks.length : 0};
}
function briefPlan(day, tradingDay, result) {
  const times = {premarket: '09:25', noon: '11:35', close: '15:05'};
  const out = [];
  for (const kind of ['premarket', 'noon', 'close']) {
    if (briefFlags[kind]) out.push({kind, day, time: times[kind], text: Core.briefText(kind, briefPayload())});
  }
  return out;
}
for (const kind of ['premarket', 'noon', 'close']) {
  const box = $('brief-' + kind);
  box.checked = !!briefFlags[kind];
  box.onchange = () => {
    briefFlags[kind] = box.checked;
    write(BRIEF_KEY, briefFlags);
    if (engine && py) refresh();
  };
}
$('send-brief').onclick = () => {
  const kind = $('brief-kind').value;
  const text = Core.briefText(kind, briefPayload());
  if (typeof notices !== 'undefined' && typeof notices.publish === 'function') notices.publish(text);
  saved.events = [{at: cnDay() + ' ' + cnTime(), text}, ...(saved.events || [])].slice(0, 200);
  write('monitor', saved);
  render(saved);
  $('log').scrollIntoView?.({block: 'nearest'});
};

/* ---------- 扫描信号追踪 ---------- */
function renderTracking() {
  const t = scanTracking;
  if (!t) { $('tracking-status').textContent = '尚未评估'; $('tracking-stats').innerHTML = ''; $('tracking-list').innerHTML = ''; return; }
  const st = t.stats || {};
  $('tracking-status').textContent = '评估于 ' + t.at + ' · 共 ' + (st.total || 0) + ' 条命中';
  $('tracking-stats').innerHTML = '<div class="stat-grid">'+
    '<div class="stat"><small>已了结</small><b>'+st.closed+' 条</b></div>'+
    '<div class="stat"><small>止盈 / 止损</small><b>'+st.targets+' / '+st.stops+'</b></div>'+
    '<div class="stat"><small>胜率</small><b>'+(st.closed ? (st.winRate*100).toFixed(1)+'%' : '—')+'</b></div>'+
    '<div class="stat"><small>已了结平均收益</small><b>'+(st.avgClosedRet == null ? '—' : st.avgClosedRet+'%')+'</b></div>'+
    '<div class="stat"><small>未了结</small><b>'+(st.open || 0)+'</b></div>'+
    '<div class="stat"><small>无数据</small><b>'+(st.nodata || 0)+'</b></div>'+
    '</div>'+
    '<p class="muted">各周期平均收益：' + Object.entries(st.avgHorizon || {}).map(([k,v]) => k+'日 '+(v == null ? '—' : v+'%')).join(' · ') + '</p>';
  $('tracking-list').innerHTML = (t.picks || []).slice(0, 60).map(p => {
    const color = p.retPct == null ? '' : (p.retPct >= 0 ? 'up' : 'down');
    const outcome = {target:'止盈', stop:'止损', open:'未了结', nodata:'无数据'}[p.outcome] || p.outcome;
    return '<div class="notice"><small>'+escapeHtml(p.entryDay)+'</small><div>'+escapeHtml(p.name)+' '+p.code+
      ' · '+outcome+(p.retPct == null ? '' : ' <span class="'+color+'">'+(p.retPct>=0?'+':'')+p.retPct+'%</span>')+
      (p.exitDay ? ' · 退出 '+p.exitDay : '')+' · 最大浮盈 '+(p.maxFavorablePct == null ? '—' : p.maxFavorablePct+'%')+
      '</div></div>';
  }).join('') || '<p class="empty">暂无命中记录</p>';
}
$('tracking-refresh').onclick = async () => {
  if (!scanHistory.length) { $('tracking-status').textContent = '暂无历史扫描记录，先完成一次收盘扫描。'; return; }
  if (!engine || !py) return;
  $('tracking-refresh').disabled = true;
  $('tracking-status').textContent = '正在拉取历史 K 线评估…';
  try {
    const codes = new Set();
    for (const h of scanHistory) for (const p of h.picks || []) codes.add(p.code);
    const barsByCode = {};
    const list = [...codes];
    for (let i = 0; i < list.length; i += 4) {
      await Promise.all(list.slice(i, i + 4).map(async code => {
        try {
          const [raw] = await bars(code, true);
          barsByCode[code] = Core.normalizeBars(raw, symbol(code))
            .filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r.day) && r.high >= r.low);
        } catch (e) { barsByCode[code] = []; }
      }));
    }
    scanTracking = {at: cnDay() + ' ' + cnTime(), ...Core.evaluateScanPicks(scanHistory, barsByCode)};
    write(TRACKING_KEY, scanTracking);
    renderTracking();
  } catch (e) { $('tracking-status').textContent = '评估失败 · ' + String(e.message || e); }
  finally { $('tracking-refresh').disabled = false; }
};

/* ---------- 成交截图导入 ---------- */
$('pick-trades').onclick = async () => {
  const button = $('pick-trades'), feedback = $('trade-image-feedback');
  button.disabled = true;
  feedback.textContent = '请选择带表头的当日成交截图。';
  try {
    if (typeof notices === 'undefined' || !notices.pickHoldingsImage) throw Error('当前设备不支持截图识别');
    const result = await notices.pickHoldingsImage();
    if (!result) { feedback.textContent = '已取消选择'; return; }
    const universe = [...(pool || []), ...(config?.portfolio || []).map(r => [r.code, r.name]), ...watch.map(w => [w.code, w.name])];
    const {rows, skipped} = Core.readTradesImage(JSON.parse(result), universe);
    importedTrades = rows.map(r => ({...r, checked: true}));
    $('trade-image-skipped').textContent = skipped.map(r => r.name + '（' + r.reason + '）').join('、');
    $('trade-image-rows').innerHTML = importedTrades.map((r, i) =>
      '<div class="config-row wide" data-import-trade="'+i+'"><label><span><input type="checkbox" data-select '+(r.checked?'checked':'')+'> '+
      escapeHtml(r.name)+' '+r.code+'</span></label><small>'+'</small>'+
      '<label>方向<select data-action><option value="BUY"'+(r.action==='BUY'?' selected':'')+'>买入</option><option value="SELL"'+(r.action==='SELL'?' selected':'')+'>卖出</option></select></label>'+
      '<label>成交价（元）<input data-price type="number" step="0.001" min="0.001" value="'+r.price+'"></label>'+
      '<label>股数<input data-shares type="number" step="1" min="1" value="'+r.shares+'"></label></div>'
    ).join('');
    $('trade-image-error').textContent = '';
    $('apply-trade-image').disabled = !rows.length;
    feedback.textContent = '识别到 '+rows.length+' 笔可导入成交，另有 '+skipped.length+' 条需核对。';
    $('trade-image-preview').showModal();
  } catch (e) { feedback.textContent = '识别失败 · ' + String(e.message || e); }
  finally { button.disabled = false; }
};
$('cancel-trade-image').onclick = () => $('trade-image-preview').close();
$('apply-trade-image').onclick = async () => {
  const cfg = readConfigForm();
  const holders = [...$('trade-image-rows').querySelectorAll('[data-import-trade]')].filter(el => el.querySelector('[data-select]').checked);
  if (!holders.length) { $('trade-image-error').textContent = '请至少勾选一笔成交。'; return; }
  const day = cnDay();
  let portfolio = cfg.portfolio;
  const added = [];
  for (const el of holders) {
    const r = importedTrades[Number(el.dataset.importTrade)];
    if (!r) continue;
    const action = el.querySelector('[data-action]').value;
    const price = el.querySelector('[data-price]').valueAsNumber, shares = el.querySelector('[data-shares]').valueAsNumber;
    if (!['BUY','SELL'].includes(action) || !(price > 0) || !Number.isSafeInteger(shares) || shares <= 0) {
      $('trade-image-error').textContent = r.code + ' 的方向、价格或股数无效。'; return;
    }
    const res = Core.applyTrade(portfolio, {code: r.code, name: r.name, action, price, shares, fee: 0, day});
    if (!res.ok) { $('trade-image-error').textContent = r.code + ' 记入失败 · ' + res.error; return; }
    portfolio = res.portfolio;
    added.push({at: day + ' ' + cnTime(), code: r.code, name: res.row.name, action, price, shares, fee: 0, realized: res.realized, note: '截图导入'});
  }
  $('apply-trade-image').disabled = true;
  try {
    const commit = {hkPortfolio:cfg.hkPortfolio,portfolio, grid:cfg.grid || {}, halfDays:cfg.halfDays || [], calendar:cfg.calendar};
    const valid = Core.validateConfig(commit);
    if (!valid.ok) { $('trade-image-error').textContent = '保存失败 · ' + valid.errors.join('；'); return; }
    writeConfigOverride({...valid.config, calendar: commit.calendar});
    trades = [...added, ...trades];
    write(TRADES_KEY, trades);
    renderTrades(); renderPendingGrid();
    $('trade-image-preview').close();
    renderConfig(configOverride || config);
    $('trade-image-feedback').textContent = '已记入 ' + added.length + ' 笔成交。';
    await applyConfig();
  } catch (e) { $('trade-image-error').textContent = String(e.message || e); }
  finally { $('apply-trade-image').disabled = false; }
};

/* ---------- 交易流水导出 ---------- */
$('export-trades').onclick = async () => {
  if (typeof notices === 'undefined') return;
  const csv = Core.tradesCsv(trades);
  const path = await notices.saveFile('stock-monitor-trades-' + cnDay() + '.csv', csv);
  $('trade-feedback').textContent = path ? '已导出交易流水 CSV' : '已取消导出';
};

/* ---------- 统计页 ---------- */
$('summary-now').onclick = () => {
  if (saved.marketDay!==cnDay() || !saved.tradingDay || cnTime()<'15:00:00' || !saveSnapshot(cnDay()))
    $('stats-summary').textContent='请在交易日收盘后刷新持仓行情，再生成摘要。';
};
$('snapshot-list').onclick = event => {
  const button = event.target.closest('[data-delete-snapshot]');
  if (!button) return;
  snapshots = snapshots.filter(s => s.day !== button.dataset.deleteSnapshot);
  write(SNAP_KEY, snapshots);
  renderStats();
};

$('refresh').onclick=()=>{ void refreshHkQuotes(); void refresh(); };$('scanButton').onclick=scanDay;
$('permission').onclick=()=>{if(typeof notices!=='undefined') notices.enable();};
async function start() {
  render(saved); renderStats(); renderScanHistory(); renderWatch(); renderPendingGrid(); renderTrades(); renderTracking();
  config=JSON.parse(await request('config.json'));
  config=Core.mergeConfig(config, configOverride);
  render(saved);
  void refreshHkQuotes();
  setInterval(refreshHkQuotes, 60000);
  document.addEventListener('visibilitychange',()=>{
    if (typeof notices !== 'undefined' && notices.setHkBackgroundTargets) {
      const onlyHk = ([key])=>isHkCode(key.split('-')[0]);
      if (document.hidden) {
        const grids = Object.fromEntries((config?.hkPortfolio||[]).filter(r=>r.shares>0 && hkGrids[r.code] !== null)
          .map(r=>[r.code,{...hkGrids[r.code],name:r.name,shares:r.shares}]));
        notices.setHkBackgroundTargets(JSON.stringify({grids,targets:(saved.targets||[]).filter(t=>isHkCode(t.code)),
          state:Object.fromEntries(Object.entries(saved.targetState||{}).filter(onlyHk))}));
      } else {
        const book = notices.setHkBackgroundTargets('');
        if (book) {
          const snapshot = JSON.parse(book);
          for (const [code,g] of Object.entries(snapshot.grids||{})) {
            if (hkGrids[code] !== null && g.info && Core.validHkGrid(g.cfg)) hkGrids[code]={cfg:g.cfg,info:g.info};
          }
          write('hk-grid-alerts',hkGrids);
          saved.targets = [...(saved.targets||[]).filter(t=>!isHkCode(t.code)), ...snapshot.targets];
          saved.targetState = {...Object.fromEntries(Object.entries(saved.targetState||{}).filter(item=>!onlyHk(item))), ...snapshot.state};
          write('monitor',saved);
        }
      }
    }
    if (!document.hidden) void refreshHkQuotes();
  });
  $('status').textContent='正在加载策略引擎…';
  const runtime=await loadPyodide({indexURL:location.origin+'/runtime/'});
  $('status').textContent='正在加载策略依赖…';
  await runtime.loadPackage(['numpy','pandas','pytz']);
  for(const file of ['strategy.py','mobile.py']) runtime.runPython(await request(file));
  runtime.globals.get('initialize')(JSON.stringify(config),saved.state?JSON.stringify(saved.state):'');
  runtime.unpackArchive(await (await fetch('xlsx.zip')).arrayBuffer(),'zip',{extractDir:'/home/pyodide'});
  engine=Object.fromEntries(['analyze','analyze_hk','tick','scan','report'].map(name=>[name,runtime.globals.get(name)]));
  pool=JSON.parse(await request('pool.json'));scanner=read(SCANNER_KEY,null);showScan();
  fillStockOptions('');
  py=runtime;$('scanButton').disabled=false;$('pick-holdings').disabled=false;$('pick-trades').disabled=false;
  syncWatchToEngine();
  renderConfig(config);
  void refreshHkQuotes();
  await refresh();
  function schedule() {
    if(document.hidden) return;
    showBackgroundReports();
    if(py.runPython('is_trading_time()') || !saved.portfolio || saved.marketDay!==cnDay()) refresh();
    else render(saved);
    if(cnTime()>='15:35:00' && !py.runPython('is_holiday()') && (!scanner || scanner.day!==cnDay())) scanDay();
  }
  setInterval(schedule,60000);
  if (!document.hidden && cnTime()>='15:35:00' && !py.runPython('is_holiday()') && (!scanner || scanner.day!==cnDay())) scanDay();
  document.addEventListener('visibilitychange',()=>{if(!document.hidden) refresh();});
}
window.StockApp = {hkGrid:code=>hkGrids[code]?.cfg,setHkGrid:(code,cfg)=>{
  hkGrids[code] = cfg ? {cfg} : null;
  write('hk-grid-alerts',hkGrids);
  renderHkPositions();
  void refreshHkQuotes();
},hkQuote:code=>hkQuotes[code],hkSignal:code=>hkLevels[code],watchName:code=>watch.find(w=>w.code===code)?.name,toggleWatch, isWatched: code => watch.some(w => w.code === code), refresh};
start().catch(e=>{$('status').textContent='启动失败 · '+String(e.message||e);$('refresh').disabled=false;$('refresh').onclick=()=>location.reload();});

$('export').onclick=()=>{
  if (!scanner || !engine) return;
  try { notices.saveReport(scanner.day, engine.report(JSON.stringify(scanner))); }
  catch (e) { $('progress').textContent='导出失败 · '+e.message; }
};
