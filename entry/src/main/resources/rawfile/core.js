'use strict';
/* 纯逻辑工具：行情解析、配置校验、交易记账、后台规则、收盘快照。浏览器挂到 window.StockCore，Node 可直接 require 做单测。 */
(function (root) {
  function roundTo(value, digits) {
    const f = Math.pow(10, digits);
    return Math.round((value + (value >= 0 ? 1 : -1) * Number.EPSILON) * f) / f;
  }

  function symbol(code) {
    code = String(code);
    return (/^[569]/.test(code) ? 'sh' : /^[48]/.test(code) ? 'bj' : 'sz') + code;
  }

  function chunk(list, size) {
    const out = [];
    const arr = Array.isArray(list) ? list : [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  }

  function parseQuotes(body) {
    const text = String(body || '');
    const quotes = {};
    let sina = false, tencent = false;
    for (const match of text.matchAll(/hq_str_(sh|sz|bj)(\d{6})="([^"]*)"/g)) {
      const f = match[3].split(',');
      const price = Number(f[3]);
      if (f.length < 32 || !(price > 0) || !/^\d{4}-\d\d-\d\d$/.test(f[30] || '') || !/^\d\d:\d\d:\d\d$/.test(f[31] || '')) continue;
      quotes[match[2]] = {name: f[0], open: Number(f[1]), previousClose: Number(f[2]), price,
        high: Number(f[4]), low: Number(f[5]), volume: Number(f[8]), stamp: f[30] + ' ' + f[31]};
      sina = true;
    }
    for (const match of text.matchAll(/v_(sh|sz|bj)(\d{6})="([^"]*)"/g)) {
      const f = match[3].split('~');
      if (f.length < 40) continue;
      const price = Number(f[3]), dt = f[30] || '';
      if (!(price > 0) || !/^\d{14}$/.test(dt)) continue;
      if (quotes[match[2]]) continue;
      const stamp = dt.slice(0, 4) + '-' + dt.slice(4, 6) + '-' + dt.slice(6, 8) + ' ' +
        dt.slice(8, 10) + ':' + dt.slice(10, 12) + ':' + dt.slice(12, 14);
      quotes[match[2]] = {name: f[1], open: Number(f[5]), previousClose: Number(f[4]), price,
        high: Number(f[33]), low: Number(f[34]), volume: Number(f[6]) * 100, stamp};
      tencent = true;
    }
    return {quotes, source: sina ? 'sina' : tencent ? 'tencent' : ''};
  }

  function normalizeBars(text, sym) {
    const raw = String(text || '').trim();
    if (!raw) return [];
    if (raw[0] === '[') {
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr.filter(r => r && typeof r === 'object').map(r => ({
        day: String(r.day), open: Number(r.open), high: Number(r.high), low: Number(r.low),
        close: Number(r.close), volume: Number(r.volume)
      }));
    }
    if (raw[0] === '{') {
      const obj = JSON.parse(raw);
      const data = obj && obj.data && obj.data[sym];
      const rows = data && (Array.isArray(data.qfqday) && data.qfqday.length ? data.qfqday : data.day);
      if (!Array.isArray(rows)) return [];
      return rows.filter(r => Array.isArray(r) && r.length >= 6).map(r => ({
        day: String(r[0]), open: Number(r[1]), high: Number(r[3]), low: Number(r[4]),
        close: Number(r[2]), volume: Math.round(Number(r[5]) * 100)
      }));
    }
    return [];
  }

  function normalizeCap(text) {
    const raw = String(text || '').trim();
    if (!raw) return [];
    const l = raw.indexOf('['), r = raw.lastIndexOf(']');
    if (l >= 0 && r > l) {
      try {
        const arr = JSON.parse(raw.slice(l, r + 1));
        if (Array.isArray(arr)) {
          return arr.filter(x => x && x.date && Number(x.amount) > 0)
            .map(x => ({date: String(x.date), amount: Number(x.amount)}));
        }
      } catch (e) { /* 继续尝试其它格式 */ }
    }
    if (raw[0] === '{') {
      try {
        const obj = JSON.parse(raw);
        const f84 = obj && obj.data && Number(obj.data.f84);
        if (f84 > 0) return [{date: '1990-01-01', amount: f84 / 10000}];
      } catch (e) { /* 继续尝试其它格式 */ }
    }
    const m = raw.match(/v_(?:sh|sz|bj)\d{6}="([^"]*)"/);
    if (m) {
      const f = m[1].split('~');
      const shares = Number(f[72]);
      if (shares > 0) return [{date: '1990-01-01', amount: shares / 10000}];
    }
    return [];
  }

  function gridPrecision(code) {
    code = String(code);
    return code.startsWith('15') || code.startsWith('16') || code.startsWith('51') ||
      code.startsWith('56') || code.startsWith('58') ? 3 : 2;
  }

  function gridPrice(basePrice, stepPct, gridNum, code) {
    return roundTo(basePrice * (1 + gridNum * stepPct / 100), gridPrecision(code));
  }

  function sellableShares(row, day) {
    return row && row.availableDay === day && Number.isInteger(row.available) ? row.available : null;
  }

  function applyTrade(portfolio, trade) {
    const list = (Array.isArray(portfolio) ? portfolio : []).map(r => ({...r}));
    const code = String(trade?.code || '').trim();
    const action = String(trade?.action || '').toUpperCase();
    const price = Number(trade?.price), shares = Number(trade?.shares);
    const fee = Number(trade?.fee ?? 0);
    if (!Number.isFinite(fee) || fee < 0) return {ok:false, error:'成交费用必须是非负数'};
    if (!/^\d{6}$/.test(code)) return {ok: false, error: '股票代码必须是 6 位数字'};
    if (action !== 'BUY' && action !== 'SELL') return {ok: false, error: '交易方向无效'};
    if (!Number.isFinite(price) || price <= 0) return {ok: false, error: '成交价必须大于 0'};
    if (!Number.isSafeInteger(shares) || shares <= 0) return {ok: false, error: '成交股数必须是正整数'};
    let row = list.find(r => r.code === code);
    const available = sellableShares(row, trade.day);
    if (action === 'BUY') {
      if (!row) {
        row = {code, name: String(trade.name || code), shares: 0, cost: price};
        list.push(row);
      }
      const oldShares = Number(row.shares) || 0;
      const oldCost = Number(row.cost) || 0;
      const newShares = oldShares + shares;
      row.cost = roundTo((oldCost * oldShares + price * shares + fee) / newShares, 4);
      if (trade.day && !oldShares) Object.assign(row,{available:0,availableDay:trade.day});
      row.shares = newShares;
      return {ok: true, portfolio: list, realized: 0, row};
    }
    if (!row) return {ok: false, error: '未找到持仓 ' + code};
    if (shares > row.shares) return {ok: false, error: '卖出数量 ' + shares + ' 超过持仓 ' + row.shares};
    if (trade.day && available === null) return {ok:false,error:'请先在配置中核对今日可卖股数'};
    if (available !== null && shares > available) return {ok:false,error:'卖出数量超过可卖股数 '+available};
    if (available !== null) row.available -= shares;
    const realized = roundTo((price - row.cost) * shares - fee, 2);
    row.shares -= shares;
    return {ok: true, portfolio: list, realized, row};
  }

  function toNumber(v) {
    if (typeof v === 'number') return v;
    if (typeof v === 'string' && v.trim() !== '') return Number(v);
    return NaN;
  }

  function validateConfig(cfg) {
    const errors = [];
    if (!cfg || typeof cfg !== 'object') return {ok: false, errors: ['配置格式错误'], config: null};
    const portfolio = [];
    if (!Array.isArray(cfg.portfolio)) {
      errors.push('持仓列表格式错误');
    } else {
      const seen = new Set();
      cfg.portfolio.forEach((row, i) => {
        const code = String(row?.code ?? '').trim();
        const name = String(row?.name ?? '').trim();
        const shares = toNumber(row?.shares);
        const cost = toNumber(row?.cost);
        const label = code || ('第 ' + (i + 1) + ' 只');
        if (!/^\d{6}$/.test(code)) errors.push(label + ' 代码必须是 6 位数字');
        else if (seen.has(code)) errors.push(label + ' 代码重复');
        if (code) seen.add(code);
        if (!name) errors.push(label + ' 名称不能为空');
        if (!Number.isInteger(shares) || shares < 0) errors.push(label + ' 股数必须是非负整数');
        if (!(cost > 0)) errors.push(label + ' 成本必须大于 0');
        if (/^\d{6}$/.test(code) && name && Number.isInteger(shares) && shares >= 0 && cost > 0) {
          const holding = {code, name, shares, cost};
          if (row.available != null) {
            if (!Number.isSafeInteger(row.available) || row.available < 0 || row.available > shares ||
                !/^\d{4}-\d{2}-\d{2}$/.test(row.availableDay)) errors.push(label+' 可卖股数或核对日期无效');
            else Object.assign(holding,{available:row.available,availableDay:row.availableDay});
          }
          portfolio.push(holding);
        }
      });
    }
    const grid = {};
    if (cfg.grid != null && (typeof cfg.grid !== 'object' || Array.isArray(cfg.grid))) {
      errors.push('网格配置格式错误');
    } else if (cfg.grid) {
      const holdingCodes = new Set(portfolio.map(r => r.code));
      for (const [code, g] of Object.entries(cfg.grid)) {
        const label = code + ' 网格';
        if (!/^\d{6}$/.test(code)) { errors.push(label + ' 代码必须是 6 位数字'); continue; }
        if (!holdingCodes.has(code)) errors.push(label + ' 对应的代码不在持仓中');
        const base = toNumber(g?.base_price), step = toNumber(g?.step_pct);
        const spg = toNumber(g?.shares_per_grid), mb = toNumber(g?.max_buy_grid), ms = toNumber(g?.max_sell_grid);
        const dyn = !!g?.step_dynamic;
        if (!(base > 0)) errors.push(label + ' 基准价必须大于 0');
        if (!(step >= 0)) errors.push(label + ' 步长不能为负');
        else if (!dyn && !(step > 0)) errors.push(label + ' 固定步长模式下步长必须大于 0');
        if (!Number.isInteger(spg) || spg <= 0) errors.push(label + ' 每格股数必须是正整数');
        if (!Number.isInteger(mb) || mb < 0) errors.push(label + ' 最大买入格必须是非负整数');
        if (!Number.isInteger(ms) || ms < 0) errors.push(label + ' 最大卖出格必须是非负整数');
        if (base > 0 && step >= 0 && (dyn || step > 0) && Number.isInteger(spg) && spg > 0 &&
          Number.isInteger(mb) && mb >= 0 && Number.isInteger(ms) && ms >= 0) {
          grid[code] = {base_price: base, step_pct: step, step_dynamic: dyn,
            shares_per_grid: spg, max_buy_grid: mb, max_sell_grid: ms};
        }
      }
    }
    let halfDays = [];
    if (cfg.halfDays != null) {
      if (!Array.isArray(cfg.halfDays)) errors.push('半日市日期格式错误');
      else halfDays = cfg.halfDays.map(d => String(d)).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d));
    }
    return {ok: errors.length === 0, errors, config: {portfolio, grid, halfDays}};
  }

  function mergeConfig(base, override) {
    const cfg = {
      portfolio: Array.isArray(base?.portfolio) ? base.portfolio : [],
      grid: base?.grid && typeof base.grid === 'object' && !Array.isArray(base.grid) ? base.grid : {},
      halfDays: Array.isArray(base?.halfDays) ? base.halfDays : []
    };
    if (base && base.state) cfg.state = base.state;
    if (override && typeof override === 'object' && Array.isArray(override.portfolio) &&
      override.grid && typeof override.grid === 'object' && !Array.isArray(override.grid)) {
      cfg.portfolio = override.portfolio;
      cfg.grid = override.grid;
      cfg.halfDays = Array.isArray(override.halfDays) ? override.halfDays : cfg.halfDays;
    }
    return cfg;
  }

  function evaluateTargets(targets, quotes, liveCodes) {
    const messages = [], pending = [];
    for (const t of targets || []) {
      const price = quotes[t.code]?.price;
      const reached = liveCodes.includes(t.code) && (t.direction === 'up' ? price >= t.price : price <= t.price);
      if (reached) {
        messages.push(t.name + ' ' + t.code + ' · 自定义到价：现价 ' + price + ' 元，' +
          (t.direction === 'up' ? '上涨目标 ' : '下跌目标 ') + t.price + ' 元');
      } else pending.push(t);
    }
    return {messages, pending};
  }

  function buildRules({tick, config, targets, tradingDay, day}) {
    const grid = [], signals = [];
    for (const row of tick?.portfolio?.stocks || []) {
      const gi = row.gridInfo, gcfg = config?.grid?.[row.code];
      if (gi && gcfg) {
        grid.push({code: row.code, name: row.name,
          buyLevel: gi.buy ? gi.buy.level : null, buyPrice: gi.buy ? gi.buy.price : null,
          sellLevel: gi.sell ? gi.sell.level : null, sellPrice: gi.sell ? gi.sell.price : null,
          shares: gcfg.shares_per_grid});
      }
      if (row.signal) {
        signals.push({code: row.code, name: row.name, buy: row.signal.buy, sl: row.signal.sl,
          tp: row.signal.tp, holding: true, signal: row.signal.signal || ''});
      }
    }
    for (const row of tick?.watch || []) {
      if (row.signal) {
        signals.push({code: row.code, name: row.name, buy: row.signal.buy, sl: row.signal.sl,
          tp: row.signal.tp, holding: false, signal: row.signal.signal || ''});
      }
    }
    return {day, tradingDay: !!tradingDay, grid,
      targets: (targets || []).map(t => ({code: t.code, name: t.name, direction: t.direction, price: t.price})),
      signals};
  }

  function dailyAttribution(day, holdings, quotes, trades = [], opening) {
    const positions = new Map(holdings.map(r => [r.code, r.shares]));
    const byCode = new Map();
    for (const t of trades) {
      if (!String(t.at).startsWith(day) || !['BUY','SELL'].includes(t.action)) continue;
      if (!byCode.has(t.code)) byCode.set(t.code, []);
      byCode.get(t.code).push(t);
    }
    const rows = [], missing = [];
    for (const code of new Set([...positions.keys(), ...byCode.keys(), ...Object.keys(opening || {})])) {
      const shares = positions.get(code) || 0, fills = byCode.get(code) || [];
      if (!shares && !fills.length && !opening?.[code]) continue;
      const q = quotes?.[code];
      const net = fills.reduce((n,t) => n + (t.action === 'BUY' ? t.shares : -t.shares), 0);
      const start = opening ? (opening[code] || 0) : shares - net;
      if (start < 0 || start + net !== shares) { missing.push(code+' 持仓与流水不符'); continue; }
      if (!q?.stamp?.startsWith(day) || !(q.previousClose > 0 && q.price > 0)) {
        missing.push(code+' 缺当日报价'); continue;
      }
      const carry = start * (q.price-q.previousClose);
      let intraday = 0, fees = 0;
      for (const t of fills) {
        intraday += (t.action === 'BUY' ? 1 : -1) * t.shares * (q.price-t.price);
        fees += Number(t.fee || 0);
      }
      rows.push({code,start,carry,intraday,fees,pnl:carry+intraday-fees});
    }
    return {rows,missing,inferred:!opening,total:roundTo(rows.reduce((n,r)=>n+r.pnl,0),2)};
  }

  function computeSnapshot({day, portfolio, quotes, state, events, scanner, watch, trades, opening}) {
    if (!portfolio || !Array.isArray(portfolio.stocks)) return null;
    const daily = dailyAttribution(day,portfolio.stocks,quotes,trades,opening);
    let gridProfit = 0;
    for (const s of Object.values(state || {})) gridProfit += Number(s?.total_profit) || 0;
    return {
      day,
      total_value: portfolio.total_value,
      total_cost: portfolio.total_cost,
      total_profit: portfolio.total_profit,
      total_profit_pct: portfolio.total_profit_pct,
      day_pnl: daily.rows.length ? daily.total : null,
      daily, closingShares:Object.fromEntries(portfolio.stocks.map(r=>[r.code,r.shares])),
      grid_profit: roundTo(gridProfit, 2),
      alerts: (events || []).filter(e => String(e.at || '').startsWith(day)).length,
      scan_picks: scanner && scanner.day === day && Array.isArray(scanner.picks) ? scanner.picks.length : 0,
      watch_count: Array.isArray(watch) ? watch.length : 0,
      saved_at: Date.now()
    };
  }

  function fmtMoney(n) {
    const v = Math.abs(Number(n) || 0).toFixed(2);
    const parts = v.split('.');
    return parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + parts[1];
  }

  function signedMoney(n) {
    n = Number(n) || 0;
    return (n > 0 ? '+' : n < 0 ? '-' : '') + fmtMoney(Math.abs(n));
  }

  function summaryText(s) {
    return String(s.day).slice(5) + ' 收盘：持仓市值 ' + fmtMoney(s.total_value) + ' 元，盈亏 ' +
      signedMoney(s.total_profit) + ' 元（' + signedMoney(s.total_profit_pct) + '%），当日 ' +
      (s.day_pnl == null ? '待核对' : signedMoney(s.day_pnl) + ' 元') + (s.daily?.missing.length ? '（部分）' : '') + '；网格累计 ' + signedMoney(s.grid_profit) + ' 元；今日提醒 ' +
      s.alerts + ' 条；扫描命中 ' + s.scan_picks + ' 只。';
  }

  function scanDiff(history) {
    const days = (Array.isArray(history) ? [...history] : []).filter(h => h && h.day)
      .sort((a, b) => a.day.localeCompare(b.day));
    const out = {};
    if (!days.length) return out;
    const last = days[days.length - 1];
    const has = (d, code) => (d.picks || []).some(p => p && p.code === code);
    for (const pick of last.picks || []) {
      const code = pick?.code;
      if (!code || code in out) continue;
      let streak = 0;
      for (let i = days.length - 1; i >= 0; i--) {
        if (has(days[i], code)) streak++;
        else break;
      }
      out[code] = {isNew: streak === 1, streak};
    }
    return out;
  }

  function mergePendingGrid(pending, events, at) {
    const list = Array.isArray(pending) ? pending.slice() : [];
    let n = 0;
    for (const ev of events || []) {
      if (!ev) continue;
      const item = {id: ev.id || (ev.code + '-' + ev.action + '-' + ev.grid + '-' + at + '-' + n++), at: ev.at || at,
        code: ev.code, name: ev.name, action: ev.action, grid: ev.grid, price: ev.price,
        shares: ev.shares, target: ev.target, text: ev.text, status: 'pending'};
      const same = list.find(x => x.status === 'pending' && x.code === item.code &&
        x.action === item.action && x.grid === item.grid);
      if (same) Object.assign(same, item, {id: same.id, at: same.at, status: 'pending'});
      else list.push(item);
    }
    return list.slice(-50);
  }

  function addWatch(watch, code, name) {
    const list = Array.isArray(watch) ? watch.slice() : [];
    const c = String(code || '').trim();
    if (!/^\d{6}$/.test(c)) return {ok: false, error: '股票代码必须是 6 位数字', list};
    if (list.some(w => w.code === c)) return {ok: false, error: '已在自选列表中', list};
    list.push({code: c, name: String(name || '').trim() || c});
    return {ok: true, list};
  }

  function removeWatch(watch, code) {
    return (Array.isArray(watch) ? watch : []).filter(w => w.code !== code);
  }

  function upsertSnapshot(snapshots, snap, max) {
    const limit = max || 120;
    const list = (Array.isArray(snapshots) ? snapshots : []).filter(s => s && s.day && s.day !== snap.day);
    list.push(snap);
    list.sort((a, b) => String(a.day).localeCompare(String(b.day)));
    return list.slice(-limit);
  }

  function recordScanHistory(history, day, picks, max) {
    const limit = max || 30;
    const clean = (Array.isArray(picks) ? picks : []).filter(p => p && /^\d{6}$/.test(String(p.code || '')))
      .map(p => {
        const row = {code: String(p.code)};
        for (const key of ['name', 'buy_price', 'stop_loss', 'take_profit', 'tscore']) {
          if (p[key] !== undefined) row[key] = p[key];
        }
        return row;
      });
    const list = (Array.isArray(history) ? history : []).filter(h => h && h.day && h.day !== day);
    list.push({day, picks: clean, saved_at: Date.now()});
    list.sort((a, b) => String(a.day).localeCompare(String(b.day)));
    return list.slice(-limit);
  }

  function buildBackup(state) {
    const s = state || {};
    const backup = {app: 'stock-monitor', version: 1, exported_at: Date.now()};
    for (const key of ['configOverride', 'watch', 'targets', 'trades', 'snapshots', 'scanHistory',
      'pendingGrid', 'state', 'pctState', 'events', 'brokerTotals', 'scanner']) {
      if (s[key] !== undefined && s[key] !== null) backup[key] = s[key];
    }
    return backup;
  }

  function parseBackup(text) {
    const errors = [];
    let obj;
    try { obj = JSON.parse(text); } catch (e) { return {ok: false, errors: ['备份文件不是有效的 JSON'], data: null}; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return {ok: false, errors: ['备份文件格式错误'], data: null};
    }
    const known = ['configOverride', 'config', 'watch', 'targets', 'trades', 'snapshots', 'scanHistory',
      'pendingGrid', 'state', 'pctState', 'events', 'brokerTotals', 'scanner', 'portfolio', 'grid'];
    if (!known.some(k => k in obj)) return {ok: false, errors: ['备份文件缺少可识别的字段'], data: null};
    const data = {};
    const cfgRaw = obj.configOverride !== undefined ? obj.configOverride : (obj.config !== undefined ? obj.config : null);
    if (cfgRaw !== null) {
      const res = validateConfig(cfgRaw);
      if (!res.ok) errors.push('备份配置无效：' + res.errors.join('；'));
      else data.configOverride = res.config;
    }
    if (obj.grid !== undefined && data.configOverride === undefined) {
      const cfg = validateConfig({portfolio: obj.portfolio, grid: obj.grid, halfDays: obj.halfDays});
      if (!cfg.ok) errors.push('备份配置无效：' + cfg.errors.join('；'));
      else data.configOverride = cfg.config;
    }
    if (obj.watch !== undefined) {
      data.watch = Array.isArray(obj.watch) ? obj.watch.filter(w => w && /^\d{6}$/.test(String(w.code || '')))
        .map(w => ({code: String(w.code), name: String(w.name || w.code)})) : [];
    }
    if (obj.targets !== undefined) {
      data.targets = Array.isArray(obj.targets) ? obj.targets.filter(t => t && /^\d{6}$/.test(String(t.code || '')) &&
        (t.direction === 'up' || t.direction === 'down') && Number(t.price) > 0)
        .map(t => ({code: String(t.code), name: String(t.name || t.code), direction: t.direction, price: Number(t.price)})) : [];
    }
    for (const key of ['trades', 'snapshots', 'scanHistory', 'pendingGrid', 'events']) {
      if (obj[key] !== undefined) {
        if (Array.isArray(obj[key])) data[key] = obj[key];
        else errors.push(key + ' 字段格式错误，应为数组');
      }
    }
    if (obj.brokerTotals !== undefined) {
      if (obj.brokerTotals && typeof obj.brokerTotals === 'object' && !Array.isArray(obj.brokerTotals) &&
          Object.entries(obj.brokerTotals).every(([day,v])=>/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(v))) data.brokerTotals = obj.brokerTotals;
      else errors.push('券商盈亏记录无效');
    }
    for (const key of ['state', 'pctState', 'scanner']) {
      if (obj[key] !== undefined) {
        if (obj[key] && typeof obj[key] === 'object' && !Array.isArray(obj[key])) data[key] = obj[key];
        else errors.push(key + ' 字段格式错误，应为对象');
      }
    }
    return {ok: errors.length === 0, errors, data};
  }

  // 平安证券双行表格：名称、持仓、成本在第一行，市值、可用、现价在第二行。
  function readHoldingsImage(boxes, universe) {
    const clean = value => String(value).normalize('NFKC').replace(/\s/g, '').toUpperCase();
    const lines = [];
    for (const box of boxes.filter(b => b.value && b.h > 0 && Number.isFinite(b.y)).sort((a,b) => a.y-b.y)) {
      const last = lines[lines.length-1];
      if (last && box.y-last.y < Math.min(box.h, last.h)*0.55) last.cells.push(box);
      else lines.push({y:box.y, h:box.h, cells:[box]});
    }
    lines.forEach(line => line.cells.sort((a,b) => a.x-b.x));
    const header = lines.find(line => {
      const text = clean(line.cells.map(b=>b.value).join(''));
      return text.includes('持仓/可用') && text.includes('成本/现价');
    });
    const headerCell = label => header?.cells.find(b=>clean(b.value).includes(label));
    const name = headerCell('市值'), shares = headerCell('持仓'), cost = headerCell('成本');
    if (!name || !shares || !cost || !(name.x < shares.x && shares.x < cost.x))
      throw Error('未识别到表头，请选择含「市值、持仓/可用、成本/现价」的完整持仓截图。');

    const names = new Map();
    for (const [code, label] of universe) {
      const key = clean(label);
      if (/^\d{6}$/.test(code)) names.set(key, names.has(key) && names.get(key) !== code ? null : code);
    }
    const rows = [], skipped = [];
    const gap = cost.x - shares.x;
    for (let i=lines.indexOf(header)+1; i<lines.length; i++) {
      const line = lines[i];
      const cells = line.cells;
      const cell = (x, margin) => clean(cells.filter(b=>Math.abs(b.x-x)<margin).map(b=>b.value).join(''));
      const label = cell(name.x, gap*0.54);
      if (!/[\u3400-\u9fff]/.test(label)) continue;
      const quantity = cell(shares.x, gap*0.49).replace(/,/g,'');
      const basis = cell(cost.x, gap*0.49).replace(/,/g,'');
      if (!quantity && !basis && !names.has(label)) continue;
      const code = names.get(label);
      const text = clean(cells.map(b=>b.value).join(''));
      let reason = '';
      if (/(HK\$?|港元|港币|沪港|深港|\$)/.test(text)) reason = '港股，暂不支持';
      else if (!code) reason = '未唯一匹配 A 股代码';
      else if (!/^\d+$/.test(quantity) || !Number.isSafeInteger(Number(quantity)) ||
               !/^\d+(?:\.\d+)?$/.test(basis) || Number(basis)<=0) reason = '股数或成本需手动核对';
      if (reason) skipped.push({name:label,reason});
      else {
        const row = {code,name:label,shares:Number(quantity),cost:Number(basis)};
        const next = lines[i+1];
        if (next && next.y-line.y < 2.2*line.h) {
          const below = x => clean(next.cells.filter(b=>Math.abs(b.x-x)<gap*0.49).map(b=>b.value).join('')).replace(/,/g,'');
          const available = below(shares.x);
          if (/^\d+(?:\.\d+)?$/.test(below(name.x)) && /^\d+$/.test(available) && Number(available)<=row.shares)
            row.available = Number(available);
        }
        rows.push(row);
      }
    }
    const counts = new Map();
    for (const r of rows) counts.set(r.code,(counts.get(r.code)||0)+1);
    for (const [code,n] of counts) if (n>1) skipped.push({name:code,reason:'截图有重复记录'});
    return {rows:rows.filter(r=>counts.get(r.code)===1), skipped};
  }

  const StockCore = {sellableShares, dailyAttribution, readHoldingsImage, roundTo, symbol, chunk, parseQuotes, normalizeBars, normalizeCap, gridPrecision,
    gridPrice, applyTrade, validateConfig, mergeConfig, evaluateTargets, buildRules, computeSnapshot,
    fmtMoney, signedMoney, summaryText, scanDiff, mergePendingGrid, addWatch, removeWatch, upsertSnapshot,
    recordScanHistory, buildBackup, parseBackup};
  if (typeof module !== 'undefined' && module.exports) module.exports = StockCore;
  if (root) root.StockCore = StockCore;
})(typeof globalThis !== 'undefined' ? globalThis : this);
