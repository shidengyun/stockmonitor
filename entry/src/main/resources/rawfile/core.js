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

  function parseHkQuote(text, code) {
    const match = /hq_str_rt_hk(\d{5})="([^"]*)"/.exec(text);
    if (!match || match[1] !== code) return null;
    const fields = match[2].split(',');
    const price = Number(fields[6]);
    const day = (fields[17] || '').replaceAll('/', '-');
    const time = fields[18] || '';
    if (!(price > 0) || !Number.isFinite(price) || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        !/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time)) return null;
    return {price, previousClose: Number(fields[3]) || null, stamp: day + ' ' + time};
  }

  function liveHkQuote(quote, at) {
    if (!quote || typeof quote.stamp !== 'string' || !(quote.price > 0)) return false;
    const local = new Date(at + 8 * 3600000).toISOString();
    const age = at - Date.parse(quote.stamp.replace(' ', 'T') + '+08:00');
    const inSession = time => (time >= '09:30' && time <= '12:00') || (time >= '13:00' && time <= '16:10');
    return quote.stamp.slice(0, 10) === local.slice(0, 10) && age >= -90000 && age <= 300000 &&
      inSession(local.slice(11, 16)) && inSession(quote.stamp.slice(11, 16));
  }

  function hkChartBars(payload, code, minutes, until) {
    if (!minutes) {
      const stock = payload?.data?.['hk' + code];
      return (stock?.qfqday || stock?.day || []).map(([day, open, close, high, low, volume]) =>
        ({day, open, close, high, low, volume}));
    }
    if (payload?.data?.code !== code || !Array.isArray(payload.data.trends)) return [];
    const buckets = new Map();
    for (const row of payload.data.trends) {
      const [stamp, op, cl, hi, lo, vol] = row.split(',');
      if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(stamp) || stamp + ':00' > until) continue;
      const [open, close, high, low, volume] = [op, cl, hi, lo, vol].map(Number);
      if (![open, close, high, low, volume].every(Number.isFinite) || low <= 0 ||
          low > Math.min(open, close) || high < Math.max(open, close) || volume < 0) continue;
      const minute = Number(stamp.slice(11, 13)) * 60 + Number(stamp.slice(14));
      const start = minute <= 720 ? 570 : 780;
      const end = start === 570 ? 720 : 960;
      if (minute < start || minute > 970) continue;
      // 分时源以分钟结束时间标记，上午九点半的开市成交并入首个多分钟周期。
      const stop = minutes === 1 ? minute : minute > 960 ? 970 :
        Math.min(end, start + minutes * Math.max(1, Math.ceil((minute - start) / minutes)));
      const day = stamp.slice(0, 11) + String(Math.floor(stop / 60)).padStart(2, '0') + ':' +
        String(stop % 60).padStart(2, '0') + ':00';
      const bar = buckets.get(day);
      if (bar) {
        bar.high = Math.max(bar.high, high);
        bar.low = Math.min(bar.low, low);
        bar.close = close;
        bar.volume += volume;
      } else buckets.set(day, {day, open, high, low, close, volume});
    }
    return [...buckets.values()];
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
    if (/^\d{5}$/.test(code)) return 3;
    return code.startsWith('15') || code.startsWith('16') || code.startsWith('51') ||
      code.startsWith('56') || code.startsWith('58') ? 3 : 2;
  }

  function gridPrice(basePrice, stepPct, gridNum, code) {
    return roundTo(basePrice * (1 + gridNum * stepPct / 100), gridPrecision(code));
  }

  function validHkGrid(g) {
    return !!g && Number.isFinite(g.base_price) && g.base_price > 0 && Number.isFinite(g.step_pct) &&
      g.step_pct > 0 && g.base_price*g.step_pct/100 >= 0.001 &&
      Number.isSafeInteger(g.shares_per_grid) && g.shares_per_grid > 0 &&
      [g.max_buy_grid,g.max_sell_grid].every(n=>Number.isInteger(n) && n>=0 && n<=100) &&
      g.step_pct*g.max_buy_grid < 100;
  }

  function updateHkGrid(grid, quote, name, code) {
    if (!grid.cfg) {
      if (!(grid.shares > 0) || !Number.isFinite(quote.price) || quote.price <= 0) return '';
      const step = Math.max(3, Math.ceil(0.1 / quote.price));
      grid.cfg = {base_price:quote.price, step_pct:step, shares_per_grid:Math.min(100,grid.shares),
        max_buy_grid:Math.min(2,Math.ceil(100/step)-1), max_sell_grid:2};
    }
    const old = grid.info?.current;
    grid.info = hkGridAtQuote(grid.cfg,old,quote.price);
    if (old == null || old === grid.info.current) return '';
    return name+' '+code+' · 网格'+(grid.info.current>old?'卖出':'买入')+
      '：现价 '+quote.price+' 港元，第 '+grid.info.current+' 格，每格 '+grid.cfg.shares_per_grid+' 股';
  }

  function hkGridAtQuote(cfg, previous, price) {
    const levelPrice = n => roundTo(cfg.base_price * (1 + n * cfg.step_pct / 100), 3);
    let level = previous ?? 0;
    while (level < cfg.max_sell_grid && price >= levelPrice(level + 1)) level++;
    while (level > -cfg.max_buy_grid && price <= levelPrice(level - 1)) level--;
    const point = n => ({level:n, price:levelPrice(n)});
    return {current:level,buy:level > -cfg.max_buy_grid ? point(level-1) : null,
      sell:level < cfg.max_sell_grid ? point(level+1) : null};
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
    function holdings(input, pattern, digits) {
      const out = [];
      if (!Array.isArray(input)) {
        errors.push('持仓列表格式错误');
      } else {
        const seen = new Set();
        input.forEach((row, i) => {
          const code = String(row?.code ?? '').trim();
          const name = String(row?.name ?? '').trim();
          const shares = toNumber(row?.shares);
          const cost = toNumber(row?.cost);
          const label = code || ('第 ' + (i + 1) + ' 只');
          if (!pattern.test(code)) errors.push(label + ' 代码必须是 ' + digits + ' 位数字');
          else if (seen.has(code)) errors.push(label + ' 代码重复');
          if (code) seen.add(code);
          if (!name) errors.push(label + ' 名称不能为空');
          if (!Number.isInteger(shares) || shares < 0) errors.push(label + ' 股数必须是非负整数');
          if (!(cost > 0)) errors.push(label + ' 成本必须大于 0');
          if (pattern.test(code) && name && Number.isInteger(shares) && shares >= 0 && cost > 0) {
            const holding = {code, name, shares, cost};
            if (row.available != null) {
              if (!Number.isSafeInteger(row.available) || row.available < 0 || row.available > shares ||
                  !/^\d{4}-\d{2}-\d{2}$/.test(row.availableDay)) errors.push(label+' 可卖股数或核对日期无效');
              else Object.assign(holding,{available:row.available,availableDay:row.availableDay});
            }
            out.push(holding);
          }
        });
      }
      return out;
    }
    const portfolio = holdings(cfg.portfolio, /^\d{6}$/, 6);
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
    const calendar = {holidays: [], workdays: []};
    if (cfg.calendar != null) {
      if (typeof cfg.calendar !== 'object' || Array.isArray(cfg.calendar)) {
        errors.push('交易日历格式错误');
      } else {
        for (const key of ['holidays', 'workdays']) {
          const list = cfg.calendar[key];
          if (list == null) continue;
          if (!Array.isArray(list)) { errors.push('交易日历格式错误'); continue; }
          for (const d of list) {
            if (/^\d{4}-\d{2}-\d{2}$/.test(String(d))) calendar[key].push(String(d));
            else errors.push('交易日历日期格式错误：' + String(d));
          }
        }
      }
    }
    const config = {portfolio, grid, halfDays};
    if (cfg.hkPortfolio !== undefined) config.hkPortfolio = holdings(cfg.hkPortfolio, /^\d{5}$/, 5);
    if (cfg.calendar != null) config.calendar = calendar;
    return {ok: errors.length === 0, errors, config};
  }

  function mergeConfig(base, override) {
    const cfg = {
      portfolio: Array.isArray(base?.portfolio) ? base.portfolio : [],
      grid: base?.grid && typeof base.grid === 'object' && !Array.isArray(base.grid) ? base.grid : {},
      halfDays: Array.isArray(base?.halfDays) ? base.halfDays : [],
      calendar: base?.calendar && typeof base.calendar === 'object' && !Array.isArray(base.calendar)
        ? base.calendar : {holidays: [], workdays: []}
    };
    if (Array.isArray(base?.hkPortfolio)) cfg.hkPortfolio = base.hkPortfolio;
    if (base && base.state) cfg.state = base.state;
    if (override && typeof override === 'object' && Array.isArray(override.portfolio) &&
      override.grid && typeof override.grid === 'object' && !Array.isArray(override.grid)) {
      cfg.portfolio = override.portfolio;
      if (Array.isArray(override.hkPortfolio)) cfg.hkPortfolio = override.hkPortfolio;
      cfg.grid = override.grid;
      cfg.halfDays = Array.isArray(override.halfDays) ? override.halfDays : cfg.halfDays;
      if (override.calendar && typeof override.calendar === 'object' && !Array.isArray(override.calendar)) {
        cfg.calendar = {holidays: Array.isArray(override.calendar.holidays) ? override.calendar.holidays : [],
          workdays: Array.isArray(override.calendar.workdays) ? override.calendar.workdays : []};
      }
    }
    return cfg;
  }

  function evaluateTargets(targets, quotes, liveCodes, options) {
    const opts = options || {};
    const day = opts.day || '';
    const prev = opts.state && typeof opts.state === 'object' ? opts.state : {};
    const state = {};
    const messages = [], pending = [];
    for (const t of targets || []) {
      if (!t) continue;
      if (t.expires && day && day > t.expires) {
        if (prev[t.code + '-' + t.direction]) state[t.code + '-' + t.direction] = prev[t.code + '-' + t.direction];
        continue;
      }
      const unit = /^\d{5}$/.test(t.code) ? ' 港元' : ' 元';
      const key = t.code + '-' + t.direction;
      const price = quotes[t.code]?.price;
      const live = liveCodes.includes(t.code) && Number.isFinite(price) && price > 0;
      if (t.direction === 'trail') {
        const pct = Number(t.pct);
        if (!(pct > 0)) { pending.push(t); continue; }
        let peak = prev[key]?.peak;
        if (live && price >= t.price) peak = Math.max(Number(peak) || 0, price);
        if (peak !== undefined && peak > 0) {
          state[key] = {peak};
          if (live && price <= peak * (1 - pct / 100)) {
            messages.push(t.name + ' ' + t.code + ' · 回落止盈：现价 ' + price + unit + '，较高点 ' + peak + unit +
              '回撤 ' + (((peak - price) / peak) * 100).toFixed(1) + '%（阈值 ' + pct + '%）');
            delete state[key];
            continue;
          }
        } else if (prev[key]) state[key] = prev[key];
        pending.push(t);
        continue;
      }
      const reached = live && (t.direction === 'up' ? price >= t.price : price <= t.price);
      if (t.repeat) {
        const lastDay = prev[key]?.triggeredDay;
        if (reached && lastDay !== day) {
          messages.push(t.name + ' ' + t.code + ' · 自定义到价：现价 ' + price + unit + '，' +
            (t.direction === 'up' ? '上涨目标 ' : '下跌目标 ') + t.price + unit);
          state[key] = {triggeredDay: day};
        } else if (lastDay) state[key] = {triggeredDay: lastDay};
        pending.push(t);
        continue;
      }
      if (reached) {
        messages.push(t.name + ' ' + t.code + ' · 自定义到价：现价 ' + price + unit + '，' +
          (t.direction === 'up' ? '上涨目标 ' : '下跌目标 ') + t.price + unit);
      } else pending.push(t);
    }
    return {messages, pending, state};
  }

  function stepHkTargets(book, code, quote, day) {
    const snapshot = JSON.parse(book);
    const result = evaluateTargets(snapshot.targets, {[code]:quote}, [code], {day,state:snapshot.state});
    const grid = snapshot.grids?.[code];
    if (grid) {
      const message = updateHkGrid(grid,quote,grid.name,code);
      if (message) result.messages.push(message);
    }
    const rule = grid?.info ? {code,name:grid.name,buyLevel:grid.info.buy?.level??null,buyPrice:grid.info.buy?.price??null,
      sellLevel:grid.info.sell?.level??null,sellPrice:grid.info.sell?.price??null,shares:grid.cfg.shares_per_grid} : null;
    return {book:JSON.stringify({...snapshot,targets:result.pending,state:result.state}),messages:result.messages,rule};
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
      targets: (targets || []).filter(t => (t.direction === 'up' || t.direction === 'down') && !t.repeat &&
        !(t.expires && day && day > t.expires))
        .map(t => ({code: t.code, name: t.name, direction: t.direction, price: t.price})),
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
    if (!/^\d{5,6}$/.test(c)) return {ok: false, error: '请输入 5 位港股或 6 位 A 股代码', list};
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
      'pendingGrid', 'hkGrids', 'state', 'pctState', 'events', 'brokerTotals', 'scanner']) {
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
      'pendingGrid', 'hkGrids', 'state', 'pctState', 'events', 'brokerTotals', 'scanner', 'portfolio', 'grid'];
    if (!known.some(k => k in obj)) return {ok: false, errors: ['备份文件缺少可识别的字段'], data: null};
    const data = {};
    if (obj.hkGrids !== undefined) {
      if (!obj.hkGrids || typeof obj.hkGrids !== 'object' || Array.isArray(obj.hkGrids) ||
          !Object.entries(obj.hkGrids).every(([code,g])=>/^\d{5}$/.test(code) && (g === null || validHkGrid(g)))) {
        errors.push('备份港股网格参数无效');
      } else data.hkGrids = obj.hkGrids;
    }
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
      data.watch = Array.isArray(obj.watch) ? obj.watch.filter(w => w && /^\d{5,6}$/.test(String(w.code || '')))
        .map(w => ({code: String(w.code), name: String(w.name || w.code)})) : [];
    }
    if (obj.targets !== undefined) {
      data.targets = Array.isArray(obj.targets) ? obj.targets.filter(t => t && /^\d{5,6}$/.test(String(t.code || '')) &&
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

  function searchStocks(pool, query, limit) {
    const max = limit || 8;
    const q = String(query || '').normalize('NFKC').trim().toUpperCase();
    if (!q || !Array.isArray(pool)) return [];
    const byCode = [], byName = [];
    for (const item of pool) {
      if (!Array.isArray(item)) continue;
      const code = String(item[0] || ''), name = String(item[1] || '').normalize('NFKC').toUpperCase();
      if (!/^\d{6}$/.test(code)) continue;
      if (code.startsWith(q)) byCode.push({code, name: item[1]});
      else if (name.includes(q) || code.includes(q)) byName.push({code, name: item[1]});
    }
    return [...byCode, ...byName].slice(0, max);
  }

  function calcIndicators(bars) {
    const list = Array.isArray(bars) ? bars : [];
    const n = list.length;
    const closes = list.map(b => Number(b.close));
    const ema = (values, period) => {
      const out = new Array(values.length).fill(null);
      const k = 2 / (period + 1);
      let prev = null;
      for (let i = 0; i < values.length; i++) {
        const v = values[i];
        if (!Number.isFinite(v)) continue;
        prev = prev === null ? v : v * k + prev * (1 - k);
        out[i] = prev;
      }
      return out;
    };
    const ema12 = ema(closes, 12), ema26 = ema(closes, 26);
    const dif = closes.map((_, i) => ema12[i] !== null && ema26[i] !== null ? ema12[i] - ema26[i] : null);
    const dea = ema(dif.map(v => v === null ? NaN : v), 9);
    const out = [];
    let kVal = 50, dVal = 50, avgGain6 = null, avgLoss6 = null, avgGain12 = null, avgLoss12 = null;
    const prevCloses = [];
    for (let i = 0; i < n; i++) {
      const row = {day: list[i].day};
      const sum = (period) => {
        if (i < period - 1) return null;
        let s = 0;
        for (let j = i - period + 1; j <= i; j++) s += closes[j];
        return s / period;
      };
      row.ma5 = sum(5);
      row.ma20 = sum(20);
      if (i >= 19) {
        let s = 0;
        for (let j = i - 19; j <= i; j++) s += closes[j];
        const mid = s / 20;
        let variance = 0;
        for (let j = i - 19; j <= i; j++) variance += (closes[j] - mid) ** 2;
        const std = Math.sqrt(variance / 20);
        row.bollMid = mid;
        row.bollUpper = mid + 2 * std;
        row.bollLower = mid - 2 * std;
      } else { row.bollMid = row.bollUpper = row.bollLower = null; }
      row.dif = dif[i];
      row.dea = dea[i];
      row.hist = dif[i] !== null && dea[i] !== null ? 2 * (dif[i] - dea[i]) : null;
      if (i >= 8) {
        let hh = -Infinity, ll = Infinity;
        for (let j = i - 8; j <= i; j++) {
          hh = Math.max(hh, Number(list[j].high));
          ll = Math.min(ll, Number(list[j].low));
        }
        const rsv = hh > ll ? (closes[i] - ll) / (hh - ll) * 100 : 50;
        kVal = kVal * 2 / 3 + rsv / 3;
        dVal = dVal * 2 / 3 + kVal / 3;
        row.k = kVal; row.d = dVal; row.j = 3 * kVal - 2 * dVal;
      } else { row.k = row.d = row.j = null; }
      if (i > 0) {
        const change = closes[i] - closes[i - 1];
        const gain = Math.max(change, 0), loss = Math.max(-change, 0);
        const step = (ag, al, period) => {
          if (i === 1) return [gain, loss];
          return [(ag * (period - 1) + gain) / period, (al * (period - 1) + loss) / period];
        };
        const [g6, l6] = step(avgGain6, avgLoss6, 6);
        avgGain6 = g6; avgLoss6 = l6;
        row.rsi6 = avgLoss6 === 0 ? (avgGain6 === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain6 / avgLoss6);
        const [g12, l12] = step(avgGain12, avgLoss12, 12);
        avgGain12 = g12; avgLoss12 = l12;
        row.rsi12 = avgLoss12 === 0 ? (avgGain12 === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain12 / avgLoss12);
      } else { row.rsi6 = null; row.rsi12 = null; }
      out.push(row);
    }
    return out;
  }

  // 输入为同一交易日、按时间排序的已收盘分钟 K 线。上下行使用对称规则。
  function calcIntradayTurns(bars) {
    if (!Array.isArray(bars) || bars.length < 2) return [];
    const turns = [];
    for (const top of [true, false]) {
      // 镜像低点后，两种方向都可以用“从起点走高，再跌破极值 K 线下沿”判定。
      let base = null, pivot = -1, peak, boundary, pullback;
      const ranges = [];
      for (let i = 0; i < bars.length; i++) {
        const b = bars[i];
        if (!b || ![b.open, b.high, b.low, b.close].every(Number.isFinite) ||
            b.low <= 0 || b.low > Math.min(b.open, b.close) || b.high < Math.max(b.open, b.close) ||
            b.volume === 0) continue;
        const high = top ? b.high : -b.low, low = top ? b.low : -b.high;
        const close = top ? b.close : -b.close;
        if (base === null) base = top ? b.open : -b.open;
        const typical = ranges.length ? ranges.reduce((sum, v) => sum + v, 0) / ranges.length : 0;
        const impulse = Math.max(Math.abs(base) * 0.005, 1.5 * typical);
        if ((pivot < 0 && high - base >= impulse) || (pivot >= 0 && high > peak)) {
          pivot = i;
          peak = high;
          boundary = low;
          pullback = Math.max(Math.abs(peak) * 0.003, typical);
        } else if (pivot >= 0 && close < boundary && peak - close >= pullback) {
          turns.push({type: top ? 'top' : 'bottom', label: top ? '冲高回落' : '探底拉升',
            pivot, confirmed: i, price: Math.abs(peak), close: b.close});
          pivot = -1;
          base = low;
        }
        // 同一根内高低出现的先后未知，起点只供后续 K 线使用。
        if (pivot < 0) base = Math.min(base, low);
        ranges.push(b.high - b.low);
        if (ranges.length > 8) ranges.shift();
      }
    }
    return turns.sort((a, b) => a.confirmed - b.confirmed);
  }

  // 分钟行情的时间是周期结束时间。历史极值仅作触价观察，不推断成交。
  function gridMinuteReports(raw, rule, until, after, targetsSince) {
    const day = until.slice(0, 10);
    const bars = (Array.isArray(raw) ? raw : []).filter(b => b && typeof b.day === 'string' &&
      b.day.startsWith(day + ' ') && b.day <= until).map(b => ({
      day: b.day, open: Number(b.open), high: Number(b.high), low: Number(b.low),
      close: Number(b.close), volume: Number(b.volume)
    })).filter(b => [b.open, b.high, b.low, b.close, b.volume].every(Number.isFinite) &&
      b.low > 0 && b.volume > 0 && b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close))
      .sort((a, b) => a.day.localeCompare(b.day));
    const records = [];
    const prefix = rule.name + ' ' + rule.code + ' · ';
    for (const t of calcIntradayTurns(bars)) {
      const at = bars[t.confirmed].day;
      if (at <= after) continue;
      records.push({at, text: prefix + t.label + '（1 分钟）' + bars[t.pivot].day.slice(11, 16) +
        ' 极值 ' + t.price.toFixed(2) + ' → ' + at.slice(11, 16) + ' 收盘确认 ' + t.close.toFixed(2)});
    }
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i], prev = bars[i - 1];
      if (b.day <= after) continue;
      const start = new Date(Date.parse(b.day.replace(' ', 'T') + 'Z') - 60000);
      if (!Number.isFinite(start.getTime()) || start.toISOString().slice(0, 19).replace('T', ' ') < targetsSince) continue;
      for (const sell of [true, false]) {
        const price = sell ? rule.sellPrice : rule.buyPrice;
        if (!(price > 0)) continue;
        const touched = sell ? (!prev || prev.high < price) && b.high >= price && b.close < price :
          (!prev || prev.low > price) && b.low <= price && b.close > price;
        if (touched) records.push({at: b.day, text: prefix + '网格盘中触价 · ' +
          (sell ? '卖格' : '买格') + ' ' + price.toFixed(2) + '，' + b.day.slice(11, 16) +
          (sell ? ' 最高 ' : ' 最低 ') + (sell ? b.high : b.low).toFixed(2) + '，收盘 ' + b.close.toFixed(2)});
      }
    }
    return {through: bars.at(-1)?.day || '', records: records.sort((a, b) => a.at.localeCompare(b.at))};
  }

  /* MACD 背离：相邻摆动高/低点中，价格创新高（新低）而 DIF 未创新高（新低）。
     返回按发生顺序排列的背离列表，from/to 为原始 K 线下标，可用于分钟线或日线。 */
  function calcDivergence(bars, options) {
    const list = Array.isArray(bars) ? bars : [];
    const opt = options && typeof options === 'object' ? options : {};
    const swing = Number.isInteger(opt.swing) && opt.swing > 0 ? opt.swing : 3;
    const minGap = Number.isInteger(opt.minGap) && opt.minGap > 0 ? opt.minGap : 2 * swing + 1;
    const minIndex = Number.isInteger(opt.minIndex) && opt.minIndex >= 0 ? opt.minIndex : 26;
    const valid = [];
    list.forEach((b, idx) => {
      if (!b || typeof b !== 'object') return;
      const high = Number(b.high), low = Number(b.low), close = Number(b.close);
      if (![high, low, close].every(Number.isFinite)) return;
      valid.push({idx, day: String(b.day ?? ''), high, low, close});
    });
    const n = valid.length;
    if (n < 2 * swing + 2) return [];
    const ind = calcIndicators(valid);
    const dif = ind.map(r => r.dif === null || r.dif === undefined ? NaN : Number(r.dif));
    const isPivotHigh = i => {
      const v = valid[i].high;
      for (let j = i - swing; j <= i + swing; j++) {
        if (j === i) continue;
        if (j < i ? !(v > valid[j].high) : !(v >= valid[j].high)) return false;
      }
      return true;
    };
    const isPivotLow = i => {
      const v = valid[i].low;
      for (let j = i - swing; j <= i + swing; j++) {
        if (j === i) continue;
        if (j < i ? !(v < valid[j].low) : !(v <= valid[j].low)) return false;
      }
      return true;
    };
    const difExtreme = (i, top) => {
      let best = NaN;
      for (let j = Math.max(0, i - swing); j <= Math.min(n - 1, i + swing); j++) {
        const v = dif[j];
        if (!Number.isFinite(v)) continue;
        if (Number.isNaN(best) || (top ? v > best : v < best)) best = v;
      }
      return best;
    };
    const out = [];
    let refHigh = -1, refLow = -1;
    for (let i = swing; i <= n - 1 - swing; i++) {
      if (i < minIndex) continue;
      if (isPivotHigh(i)) {
        if (refHigh < 0) refHigh = i;
        else if (i - refHigh >= minGap) {
          const d0 = difExtreme(refHigh, true), d1 = difExtreme(i, true);
          if (valid[i].high > valid[refHigh].high && Number.isFinite(d0) && Number.isFinite(d1) && d1 < d0) {
            out.push({type: 'top', label: '顶背离', from: valid[refHigh].idx, to: valid[i].idx,
              fromDay: valid[refHigh].day, toDay: valid[i].day,
              confirmed: valid[i + swing].idx, confirmedDay: valid[i + swing].day,
              priceFrom: valid[refHigh].high, priceTo: valid[i].high,
              difFrom: roundTo(d0, 4), difTo: roundTo(d1, 4)});
            refHigh = i;
          } else if (valid[i].high > valid[refHigh].high) {
            refHigh = i; // 价格与 DIF 同步创新高，更新参考高点
          }
        }
      }
      if (isPivotLow(i)) {
        if (refLow < 0) refLow = i;
        else if (i - refLow >= minGap) {
          const d0 = difExtreme(refLow, false), d1 = difExtreme(i, false);
          if (valid[i].low < valid[refLow].low && Number.isFinite(d0) && Number.isFinite(d1) && d1 > d0) {
            out.push({type: 'bottom', label: '底背离', from: valid[refLow].idx, to: valid[i].idx,
              fromDay: valid[refLow].day, toDay: valid[i].day,
              confirmed: valid[i + swing].idx, confirmedDay: valid[i + swing].day,
              priceFrom: valid[refLow].low, priceTo: valid[i].low,
              difFrom: roundTo(d0, 4), difTo: roundTo(d1, 4)});
            refLow = i;
          } else if (valid[i].low < valid[refLow].low) {
            refLow = i;
          }
        }
      }
    }
    return out;
  }

  function evaluateScanPicks(history, barsByCode) {
    const picks = [];
    const horizons = [1, 3, 5, 10, 20];
    for (const entry of Array.isArray(history) ? history : []) {
      if (!entry || !entry.day) continue;
      for (const pick of entry.picks || []) {
        if (!pick || !/^\d{6}$/.test(String(pick.code || ''))) continue;
        const bars = (barsByCode?.[pick.code] || []).filter(b => b && b.day > entry.day).sort((a, b) => String(a.day).localeCompare(String(b.day)));
        const row = {code: String(pick.code), name: pick.name || pick.code, entryDay: entry.day,
          buy_price: pick.buy_price, stop_loss: pick.stop_loss, take_profit: pick.take_profit,
          outcome: 'nodata', exitDay: null, retPct: null, maxFavorablePct: null, horizons: {}};
        if (!bars.length || !(Number(pick.buy_price) > 0)) { picks.push(row); continue; }
        const buy = Number(pick.buy_price), sl = Number(pick.stop_loss), tp = Number(pick.take_profit);
        let maxHigh = -Infinity, exit = null;
        for (const b of bars) {
          maxHigh = Math.max(maxHigh, Number(b.high));
          if (tp > 0 && Number(b.high) >= tp) { exit = {outcome: 'target', day: b.day, price: tp}; break; }
          if (sl > 0 && Number(b.low) <= sl) { exit = {outcome: 'stop', day: b.day, price: sl}; break; }
        }
        row.maxFavorablePct = roundTo((maxHigh / buy - 1) * 100, 2);
        horizons.forEach((h, i) => {
          const bar = bars[h - 1];
          if (bar && Number(bar.close) > 0) row.horizons[String(h)] = roundTo((Number(bar.close) / buy - 1) * 100, 2);
        });
        if (exit) {
          row.outcome = exit.outcome; row.exitDay = exit.day;
          row.retPct = roundTo((exit.price / buy - 1) * 100, 2);
        } else {
          row.outcome = 'open';
          row.retPct = roundTo((Number(bars[bars.length - 1].close) / buy - 1) * 100, 2);
        }
        picks.push(row);
      }
    }
    const closed = picks.filter(p => p.outcome === 'target' || p.outcome === 'stop');
    const targets = picks.filter(p => p.outcome === 'target').length;
    const stops = picks.filter(p => p.outcome === 'stop').length;
    const avg = arr => arr.length ? roundTo(arr.reduce((s, v) => s + v, 0) / arr.length, 2) : null;
    return {picks, stats: {
      total: picks.length, closed: closed.length, targets, stops,
      open: picks.filter(p => p.outcome === 'open').length,
      nodata: picks.filter(p => p.outcome === 'nodata').length,
      winRate: closed.length ? roundTo(targets / closed.length, 4) : 0,
      avgClosedRet: avg(closed.filter(p => p.retPct !== null).map(p => p.retPct)),
      avgHorizon: Object.fromEntries(horizons.map(h => [String(h), avg(picks.map(p => p.horizons[String(h)]).filter(v => v !== undefined))]))
    }};
  }

  function briefText(kind, data) {
    const d = data || {};
    const pnl = d.dayPnl == null ? '待核对' : signedMoney(d.dayPnl) + ' 元';
    if (kind === 'premarket') {
      return '盘前：持仓市值 ' + fmtMoney(d.totalValue || 0) + ' 元，' + (d.watchCount || 0) + ' 只自选，' +
        (d.pendingGrid || 0) + ' 条待确认网格。';
    }
    if (kind === 'noon') {
      return '午盘：持仓市值 ' + fmtMoney(d.totalValue || 0) + ' 元，当日 ' + pnl + '，网格累计 ' +
        signedMoney(d.gridProfit || 0) + ' 元，提醒 ' + (d.alerts || 0) + ' 条。';
    }
    if (kind === 'close') {
      return '收盘：持仓市值 ' + fmtMoney(d.totalValue || 0) + ' 元，当日 ' + pnl + '，盈亏 ' +
        signedMoney(d.totalProfit || 0) + ' 元，网格累计 ' + signedMoney(d.gridProfit || 0) + ' 元，扫描命中 ' +
        (d.scanPicks || 0) + ' 只。';
    }
    return '持仓市值 ' + fmtMoney(d.totalValue || 0) + ' 元。';
  }

  function readTradesImage(boxes, universe) {
    const clean = value => String(value).normalize('NFKC').replace(/\s/g, '').toUpperCase();
    const lines = [];
    for (const box of (Array.isArray(boxes) ? boxes : []).filter(b => b && b.value && b.h > 0 && Number.isFinite(b.y))
      .sort((a, b) => a.y - b.y)) {
      const last = lines[lines.length - 1];
      if (last && box.y - last.y < Math.min(box.h, last.h) * 0.55) last.cells.push(box);
      else lines.push({y: box.y, h: box.h, cells: [box]});
    }
    lines.forEach(line => line.cells.sort((a, b) => a.x - b.x));
    const header = lines.find(line => {
      const text = clean(line.cells.map(b => b.value).join(''));
      return text.includes('证券名称') && (text.includes('买卖标志') || text.includes('操作') || text.includes('方向')) &&
        text.includes('成交价格') && text.includes('成交数量');
    });
    const headerCell = labels => header ? header.cells.find(b => labels.some(l => clean(b.value).includes(l))) : null;
    const nameCol = headerCell(['证券名称']), actionCol = headerCell(['买卖标志', '操作', '方向']);
    const priceCol = headerCell(['成交价格']), sharesCol = headerCell(['成交数量']);
    if (!header || !nameCol || !actionCol || !priceCol || !sharesCol) {
      throw Error('未识别到表头，请选择包含「证券名称、买卖标志、成交价格、成交数量」的成交截图。');
    }
    const names = new Map();
    for (const item of Array.isArray(universe) ? universe : []) {
      if (!Array.isArray(item)) continue;
      const code = String(item[0] || ''), key = clean(item[1] || '');
      if (/^\d{6}$/.test(code) && key) names.set(key, names.has(key) && names.get(key) !== code ? null : code);
    }
    const xs = [nameCol.x, actionCol.x, priceCol.x, sharesCol.x].sort((a, b) => a - b);
    const gaps = xs.slice(1).map((x, i) => x - xs[i]);
    const tol = Math.min(...gaps) * 0.5;
    const rows = [], skipped = [];
    for (const line of lines.slice(lines.indexOf(header) + 1)) {
      const cells = line.cells;
      const cell = x => clean(cells.filter(b => Math.abs(b.x - x) < tol).map(b => b.value).join(''));
      const label = cell(nameCol.x);
      if (!label || !/[\u3400-\u9fff]/.test(label)) continue;
      const actionText = cell(actionCol.x);
      const priceText = cell(priceCol.x).replace(/,/g, '');
      const sharesText = cell(sharesCol.x).replace(/,/g, '');
      const code = names.get(label);
      let reason = '';
      if (!code) reason = '未唯一匹配 A 股代码';
      else if (!/买|卖|证券买入|证券卖出/.test(actionText)) reason = '买卖方向无法识别';
      else if (!/^\d+(?:\.\d+)?$/.test(priceText) || !(Number(priceText) > 0)) reason = '成交价格无效';
      else if (!/^\d+$/.test(sharesText) || !(Number(sharesText) > 0)) reason = '成交数量无效';
      if (reason) skipped.push({name: label, reason});
      else rows.push({code, name: label, action: /买/.test(actionText) ? 'BUY' : 'SELL',
        price: Number(priceText), shares: Number(sharesText)});
    }
    return {rows, skipped};
  }

  function simulateGrid(bars, cfg) {
    const list = (Array.isArray(bars) ? bars : []).filter(b => b && Number(b.close) > 0);
    const base = Number(cfg?.base_price), step = Number(cfg?.step_pct);
    const shares = Number(cfg?.shares_per_grid);
    if (!(base > 0) || !(step > 0) || !(shares > 0) || !list.length) {
      return {trades: [], realized: 0, buys: 0, sells: 0, maxCapital: 0, finalGrid: 0, paired: 0};
    }
    const minBuy = -(Number(cfg.max_buy_grid) || 0), maxSell = Number(cfg.max_sell_grid) || 0;
    const priceAt = n => roundTo(base * (1 + n * step / 100), gridPrecision(cfg.code || ''));
    let grid = 0, cash = 0, realized = 0, maxCapital = 0, paired = 0;
    const buysQ = [], trades = [];
    const buy = (day, level) => {
      const price = priceAt(level);
      trades.push({day, action: 'BUY', grid: level, price, shares});
      buysQ.push({price, shares});
      cash += price * shares;
      maxCapital = Math.max(maxCapital, cash);
      grid = level;
    };
    const sell = (day, level) => {
      const price = priceAt(level);
      trades.push({day, action: 'SELL', grid: level, price, shares});
      if (buysQ.length) {
        const b = buysQ.shift();
        realized += (price - b.price) * b.shares;
        cash -= b.price * b.shares;
        paired++;
      }
      grid = level;
    };
    for (const bar of list) {
      const low = Number(bar.low), high = Number(bar.high);
      let guard = 0;
      while (grid - 1 >= minBuy && Number.isFinite(low) && low <= priceAt(grid - 1) && guard++ < 50) buy(bar.day, grid - 1);
      while (grid + 1 <= maxSell && Number.isFinite(high) && high >= priceAt(grid + 1) && guard++ < 100) sell(bar.day, grid + 1);
      if (guard >= 100) break;
    }
    return {trades, realized: roundTo(realized, 2), buys: trades.filter(t => t.action === 'BUY').length,
      sells: trades.filter(t => t.action === 'SELL').length, maxCapital: roundTo(maxCapital, 2),
      finalGrid: grid, paired};
  }

  function riskOverview(portfolio, snapshots, grid) {
    const stocks = Array.isArray(portfolio?.stocks) ? portfolio.stocks : [];
    const total = Number(portfolio?.total_value) || 0;
    const values = stocks.map(r => Number(r.value) || 0).sort((a, b) => b - a);
    const pct = v => total > 0 ? roundTo(v / total * 100, 2) : 0;
    let peak = 0, maxDrawdown = 0;
    for (const s of Array.isArray(snapshots) ? snapshots : []) {
      const v = Number(s?.total_value);
      if (!(v > 0)) continue;
      if (v > peak) peak = v;
      if (peak > 0) maxDrawdown = Math.max(maxDrawdown, (peak - v) / peak * 100);
    }
    let gridCapital = 0;
    for (const g of Object.values(grid || {})) {
      if (!g) continue;
      gridCapital += (Number(g.base_price) || 0) * (Number(g.shares_per_grid) || 0) * (Number(g.max_buy_grid) || 0);
    }
    return {top1Pct: pct(values[0] || 0), top3Pct: pct(values.slice(0,3).reduce((sum,v)=>sum+v,0)),
      maxDrawdownPct: roundTo(maxDrawdown, 2), gridCapital: roundTo(gridCapital, 2),
      gridCapitalPct: pct(gridCapital), holdings: stocks.length};
  }

  function csvCell(value) {
    const text = value == null ? '' : String(value);
    return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  }

  function tradesCsv(trades) {
    const header = ['时间', '代码', '名称', '方向', '价格', '股数', '成交金额', '费用', '已实现盈亏', '备注'];
    const lines = [header.join(',')];
    for (const t of Array.isArray(trades) ? trades : []) {
      if (!t) continue;
      const price = Number(t.price) || 0, shares = Number(t.shares) || 0;
      lines.push([csvCell(t.at), csvCell(t.code), csvCell(t.name), csvCell(t.action === 'BUY' ? '买入' : '卖出'),
        price, shares, (price * shares).toFixed(2), (Number(t.fee) || 0).toFixed(2),
        (Number(t.realized) || 0).toFixed(2), csvCell(t.note)].join(','));
    }
    return '\ufeff' + lines.join('\n') + '\n';
  }

  function monthlySummary(trades) {
    const months = new Map();
    for (const t of Array.isArray(trades) ? trades : []) {
      if (!t || !/^\d{4}-\d{2}/.test(String(t.at || ''))) continue;
      const month = String(t.at).slice(0, 7);
      if (!months.has(month)) months.set(month, {month, realized: 0, fees: 0, sellCount: 0, wins: 0, tradeCount: 0, buyCount: 0});
      const m = months.get(month);
      m.tradeCount++;
      m.fees += Number(t.fee) || 0;
      if (t.action === 'SELL') {
        m.sellCount++;
        m.realized += Number(t.realized) || 0;
        if ((Number(t.realized) || 0) > 0) m.wins++;
      } else if (t.action === 'BUY') m.buyCount++;
    }
    return [...months.values()].sort((a, b) => b.month.localeCompare(a.month)).map(m => ({
      ...m, realized: roundTo(m.realized, 2), fees: roundTo(m.fees, 2),
      winRate: m.sellCount ? roundTo(m.wins / m.sellCount, 4) : 0}));
  }

  const StockCore = {searchStocks, calcIndicators, calcIntradayTurns, gridMinuteReports, calcDivergence, evaluateScanPicks, briefText, readTradesImage, simulateGrid,
    riskOverview, tradesCsv, monthlySummary, sellableShares, dailyAttribution, readHoldingsImage, roundTo, symbol, chunk, stepHkTargets, liveHkQuote, hkChartBars, parseHkQuote, parseQuotes, normalizeBars, normalizeCap, gridPrecision,
    gridPrice, validHkGrid, hkGridAtQuote, updateHkGrid, applyTrade, validateConfig, mergeConfig, evaluateTargets, buildRules, computeSnapshot,
    fmtMoney, signedMoney, summaryText, scanDiff, mergePendingGrid, addWatch, removeWatch, upsertSnapshot,
    recordScanHistory, buildBackup, parseBackup};
  if (typeof module !== 'undefined' && module.exports) module.exports = StockCore;
  if (root) root.StockCore = StockCore;
})(typeof globalThis !== 'undefined' ? globalThis : this);
