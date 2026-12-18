'use strict';
(() => {
  const dialog = $('stock-detail');
  const canvas = $('candles');
  const left = 52;
  const right = 6;
  let stock, history = [], rows = [], selected = 0, generation = 0, days = 60, divergences = [];
  const DEFAULT_MINUTES = 1;
  let minutes = DEFAULT_MINUTES;
  let turns = [];
  const isHk = () => /^\d{5}$/.test(stock?.code);
  const averages = [{period:5, key:'ma5', color:'#B0661B'}, {period:20, key:'ma20', color:'#4A54A8'}];
  const overlayColors = {buy:'#C43B32', sl:'#0F7A57', tp:'#A96B14', grid:'#4A54A8'};
  const palette = {
    axis: '#7F8F87', grid: '#E4EAE4', crosshair: '#8FA198', flat: '#7F8F87',
    up: '#C43B32', down: '#0F7A57', upSoft: 'rgba(196,59,50,.42)', downSoft: 'rgba(15,122,87,.42)'
  };

  function signalOf(code) {
    if (isHk()) return window.StockApp?.hkSignal?.(code);
    return saved.portfolio?.stocks?.find(r => r.code === code)?.signal ||
      saved.watchRows?.find(r => r.code === code)?.signal || null;
  }
  function overlayLines() {
    if (minutes || !stock || !rows.length) return [];
    const out = [], sig = signalOf(stock.code);
    if (sig) {
      if (sig.buy > 0) out.push({price: sig.buy, kind: 'buy', label: '买点 ' + sig.buy, dash: [5, 4]});
      if (sig.sl > 0) out.push({price: sig.sl, kind: 'sl', label: '止损 ' + sig.sl, dash: [5, 4]});
      if (sig.tp > 0) out.push({price: sig.tp, kind: 'tp', label: '止盈 ' + sig.tp, dash: [5, 4]});
    }
    const g = config?.grid?.[stock.code];
    if (g && window.StockCore) {
      const state = saved.state?.[stock.code];
      const current = state?.current_grid;
      let from = -g.max_buy_grid, to = g.max_sell_grid;
      if (Number.isInteger(current)) { from = Math.max(from, current - 1); to = Math.min(to, current + 1); }
      for (let n = from; n <= to && out.length < 12; n++) {
        const price = StockCore.gridPrice(g.base_price, g.step_pct, n, stock.code);
        if (price > 0) out.push({price, kind: 'grid', label: '网格 ' + (n >= 0 ? '+' : '') + n + ' ' + price, dash: [2, 3]});
      }
    }
    return out;
  }
  function renderOverlays(lines) {
    const box = $('chart-overlays');
    if (!lines.length) { box.innerHTML = ''; return; }
    box.innerHTML = lines.map(l => '<span class="ov-' + l.kind + '">' + escapeHtml(l.label) + '</span>').join('');
  }

  function calculateAverages(data) {
    for (const {period, key} of averages) {
      let sum = 0;
      data.forEach((row, i) => {
        sum += row.close;
        if (i >= period) sum -= data[i - period].close;
        row[key] = i >= period - 1 ? sum / period : null;
      });
    }
    if (window.StockCore) {
      const ind = StockCore.calcIndicators(data);
      data.forEach((row, i) => Object.assign(row, ind[i]));
    }
  }

  function indicatorKind() { return $('chart-indicator') ? $('chart-indicator').value : 'none'; }

  function latestDayBars() {
    const latestDay = history.at(-1)?.day.slice(0, 10);
    return history.filter(r => r.day.startsWith(latestDay));
  }
  function updateSignals() {
    turns = [];
    divergences = [];
    if (!window.StockCore) return;
    if (!minutes) {
      divergences = StockCore.calcDivergence(history);
      return;
    }
    const today = latestDayBars();
    const cutoff = cnDay() + ' ' + cnTime();
    const closed = today.filter(r => r.day <= cutoff);
    const start = history.length - today.length;
    turns = StockCore.calcIntradayTurns(closed);
    // 窗口按周期固定，追加第 24 根时不会改写早盘已经确认的背离。
    divergences = StockCore.calcDivergence(history.slice(0, start + closed.length), {
      minIndex: start, swing: minutes >= 15 ? 2 : 3
    });
  }
  function shortDay(day) {
    return minutes ? String(day).slice(5, 16) : String(day).slice(5);
  }
  function divergenceSummary() {
    if (!divergences.length) return '';
    const last = divergences[divergences.length - 1];
    return ' · 最近' + last.label + ' ' + shortDay(last.fromDay) + ' → ' + shortDay(last.toDay) +
      (minutes ? '（' + last.confirmedDay.slice(11, 16) + ' 确认）' : '');
  }

  function turnDescription(turn) {
    const pivot = rows[turn.pivot], confirmed = rows[turn.confirmed];
    const offset = history.length - rows.length;
    const divergence = divergences.find(d => d.type === turn.type && d.to === offset + turn.pivot);
    const detail = divergence ? ' · 同一极值' + divergence.label + ' ' + divergence.confirmedDay.slice(11, 16) + ' 确认' : '';
    return turn.label + ' ' + pivot.day.slice(11, 16) + ' ' + money(turn.price) +
      ' → ' + confirmed.day.slice(11, 16) + ' 收盘确认 ' + money(turn.close) + detail;
  }

  function drawIndicator(kind, ctx, width, step, x) {
    const area = $('indicator');
    if (!area) return;
    if (!kind || kind === 'none' || kind === 'BOLL') { area.hidden = true; return; }
    area.hidden = false;
    const cw = area.clientWidth || width || 320, ch = area.clientHeight || 90;
    const ratio = window.devicePixelRatio || 1;
    area.width = Math.round(cw * ratio);
    area.height = Math.round(ch * ratio);
    const ictx = area.getContext('2d');
    ictx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ictx.clearRect(0, 0, cw, ch);
    ictx.font = '10px "HarmonyOS Sans SC", system-ui, sans-serif';
    ictx.fillStyle = palette.axis;
    const left = 52, right = 6;
    const plotW = cw - left - right;
    const sx = i => left + (step * (i + 0.5)) * (plotW / (width - left - right || 1));
    const line = (key, color, lo, hi, label) => {
      ictx.strokeStyle = color; ictx.lineWidth = 1.2; ictx.beginPath();
      let started = false;
      rows.forEach((r, i) => {
        const v = r[key];
        if (v == null || !Number.isFinite(v)) { started = false; return; }
        const y = 6 + (hi - v) / (hi - lo || 1) * (ch - 18);
        if (started) ictx.lineTo(sx(i), y); else ictx.moveTo(sx(i), y);
        started = true;
      });
      ictx.stroke();
      if (label) { ictx.fillStyle = palette.axis; ictx.fillText(label, 2, 12); }
    };
    if (kind === 'BOLL') {
      const vals = rows.flatMap(r => [r.bollUpper, r.bollLower]).filter(Number.isFinite);
      if (!vals.length) return;
      const lo = Math.min(...vals), hi = Math.max(...vals);
      line('bollUpper', '#B0661B', lo, hi); line('bollMid', '#4A54A8', lo, hi); line('bollLower', '#B0661B', lo, hi);
      ictx.fillText('BOLL', 2, 12);
    } else if (kind === 'MACD') {
      const vals = rows.flatMap(r => [r.dif, r.dea, r.hist]).filter(Number.isFinite);
      const max = Math.max(...vals.map(Math.abs), 0.0001);
      const midY = ch / 2;
      rows.forEach((r, i) => {
        if (r.hist == null) return;
        ictx.fillStyle = r.hist >= 0 ? palette.up : palette.down;
        const h = Math.abs(r.hist) / max * (ch / 2 - 6);
        ictx.fillRect(sx(i) - Math.max(1, step * 0.35), r.hist >= 0 ? midY - h : midY, Math.max(1, step * 0.7), h);
      });
      line('dif', '#B0661B', -max, max, 'MACD'); line('dea', '#4A54A8', -max, max);
    } else if (kind === 'KDJ') {
      line('k', '#B0661B', 0, 100, 'KDJ'); line('d', '#4A54A8', 0, 100); line('j', '#1F6B56', -20, 120);
    } else if (kind === 'RSI') {
      line('rsi6', '#B0661B', 0, 100, 'RSI'); line('rsi12', '#4A54A8', 0, 100);
    }
  }

  function mergeQuote(bars, quote, today) {
    if (!quote || quote.stamp.slice(0,10) !== today || quote.stamp.slice(11) < '09:30:00') return false;
    const {open, high, low, price, volume, stamp} = quote;
    if (![open, high, low, price, volume].every(Number.isFinite) || volume <= 0 ||
        low <= 0 || low > Math.min(open,price) || high < Math.max(open,price)) return false;
    const last = bars[bars.length - 1];
    if (last && (last.day > today || (last.day === today && (last.volume > volume ||
        (last.stamp && last.stamp >= stamp))))) return false;
    const bar = {day:today, open, high, low, close:price, volume, stamp};
    if (last?.day === today) bars[bars.length - 1] = bar;
    else bars.push(bar);
    return true;
  }

  function setPeriod(value, followLatest = false) {
    const day = followLatest ? undefined : rows[selected]?.day;
    days = value;
    const latestDay = history.at(-1)?.day.slice(0,10);
    rows = minutes ? latestDayBars() : history.slice(-days);
    for (const button of $('chart-period').querySelectorAll('button')) {
      button.setAttribute('aria-pressed', Number(button.dataset.days) === days);
    }
    if (!rows.length) return;
    $('chart-status').textContent = (minutes
      ? latestDay+' · '+minutes+' 分钟 K 线 · 共 '+rows.length+' 根 · 按周期结束时间标记'
      : '共 '+rows.length+' 个交易日'+(isHk() ? ' · 港元 · 前复权' : '')+' · 点选查看当日数据') + divergenceSummary();
    const lastTurn = turns.at(-1);
    if (lastTurn) $('chart-status').textContent += ' · 最近' + turnDescription(lastTurn);
    const index = rows.findIndex(r => r.day === day);
    select(index < 0 ? rows.length - 1 : index);
  }
  $('chart-period').onclick = event => {
    const button = event.target.closest('[data-days]');
    if (button) setPeriod(Number(button.dataset.days));
  };

  function draw() {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !rows.length) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext('2d');
    ctx.scale(ratio, ratio);
    const step = (width - left - right) / rows.length;
    const x = i => left + step * (i + 0.5);
    const showBoll = !minutes && indicatorKind() === 'BOLL';
    const visibleAverages = rows.flatMap(r => showBoll ? [r.ma5, r.ma20, r.bollUpper, r.bollLower] : [r.ma5, r.ma20]).filter(Number.isFinite);
    const high = Math.max(...visibleAverages, ...rows.map(r => r.high));
    const low = Math.min(...visibleAverages, ...rows.map(r => r.low));
    const pad = Math.max((high - low) * 0.05, 0.01);
    const top = high + pad, bottom = low - pad;
    const priceY = price => 8 + (top - price) / (top - bottom) * 138;
    const maxVolume = Math.max(1, ...rows.map(r => r.volume));
    function line(x1, y1, x2, y2, color) {
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.font = '11px "HarmonyOS Sans SC", system-ui, sans-serif';
    ctx.fillStyle = palette.axis;
    ctx.save();
    ctx.setLineDash([2, 3]);
    for (let i = 0; i <= 3; i++) {
      const price = top - (top - bottom) * i / 3;
      const y = priceY(price);
      ctx.fillText(price.toFixed(2), 0, y + 4);
      line(left, y, width - right, y, palette.grid);
    }
    ctx.restore();
    ctx.fillText('成交量', 0, 184);
    ctx.fillText(rows[0].day.slice(minutes ? 11 : 5, minutes ? 16 : undefined), left, height - 3);
    ctx.textAlign = 'right';
    ctx.fillText(rows[rows.length - 1].day.slice(minutes ? 11 : 5, minutes ? 16 : undefined), width - right, height - 3);
    ctx.fillStyle = 'rgba(20,70,58,.05)';
    ctx.fillRect(x(selected) - step / 2, 5, Math.max(step, 2), 200);
    ctx.save();
    ctx.setLineDash([3, 3]);
    line(x(selected), 5, x(selected), 205, palette.crosshair);
    ctx.restore();
    rows.forEach((r, i) => {
      const color = r.close > r.open ? palette.up : r.close < r.open ? palette.down : palette.flat;
      const barWidth = Math.max(1, step * 0.72);
      line(x(i), priceY(r.high), x(i), priceY(r.low), color);
      ctx.fillStyle = color;
      ctx.fillRect(x(i) - barWidth / 2, priceY(Math.max(r.open, r.close)), barWidth, Math.max(1, Math.abs(priceY(r.open) - priceY(r.close))));
      const volumeHeight = r.volume / maxVolume * 42;
      ctx.fillStyle = r.close > r.open ? palette.upSoft : r.close < r.open ? palette.downSoft : 'rgba(127,143,135,.35)';
      ctx.fillRect(x(i) - barWidth / 2, 205 - volumeHeight, barWidth, volumeHeight);
    });
    for (const {key, color} of averages) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      let started = false;
      rows.forEach((r, i) => {
        if (r[key] === null) return;
        if (started) ctx.lineTo(x(i), priceY(r[key]));
        else ctx.moveTo(x(i), priceY(r[key]));
        started = true;
      });
      ctx.stroke();
    }
    if (showBoll) {
      for (const key of ['bollUpper', 'bollLower']) {
        ctx.strokeStyle = '#B0661B';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        let started = false;
        rows.forEach((r, i) => {
          if (r[key] == null) { started = false; return; }
          if (started) ctx.lineTo(x(i), priceY(r[key]));
          else ctx.moveTo(x(i), priceY(r[key]));
          started = true;
        });
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    const lines = overlayLines();
    renderOverlays(lines);
    ctx.setLineDash([]);
    ctx.lineWidth = 1;
    ctx.font = '10px "HarmonyOS Sans SC", system-ui, sans-serif';
    for (const l of lines) {
      if (!(l.price >= bottom && l.price <= top)) continue;
      const y = priceY(l.price);
      ctx.strokeStyle = overlayColors[l.kind];
      ctx.setLineDash(l.dash);
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(width - right, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = overlayColors[l.kind];
      ctx.textAlign = 'right';
      ctx.fillText(l.label, width - right - 2, y - 2);
      ctx.textAlign = 'left';
    }
    const offset = history.length - rows.length;
    for (const div of divergences) {
      const a = div.from - offset, b = div.to - offset;
      if (a < 0 || b < 0 || a >= rows.length || b >= rows.length) continue;
      const top = div.type === 'top';
      const y1 = priceY(top ? rows[a].high : rows[a].low);
      const y2 = priceY(top ? rows[b].high : rows[b].low);
      ctx.strokeStyle = top ? palette.down : palette.up;
      ctx.fillStyle = ctx.strokeStyle;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(x(a), y1);
      ctx.lineTo(x(b), y2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.textAlign = 'center';
      ctx.fillText(div.label, x(b), Math.max(12, Math.min(146, top ? y2 - 5 : y2 + 13)));
      ctx.textAlign = 'left';
    }
    for (const turn of turns) {
      const color = turn.type === 'top' ? palette.down : palette.up;
      const px = x(turn.pivot), py = priceY(turn.price);
      const cx = x(turn.confirmed), cy = priceY(turn.close);
      line(px, py, cx, cy, color);
      ctx.fillStyle = color;
      ctx.fillRect(px - 2, py - 2, 4, 4);
      ctx.textAlign = 'center';
      ctx.fillText(turn.type === 'top' ? '落' : '升', cx,
        Math.max(12, Math.min(155, cy + (turn.type === 'top' ? 12 : -5))));
    }
    drawIndicator(indicatorKind(), ctx, width, step, x);
  }

  function select(index) {
    selected = Math.max(0, Math.min(rows.length - 1, index));
    const r = rows[selected];
    const forming = minutes && r.day.slice(0,10) === cnDay() && r.day.slice(11) > cnTime();
    const intraday = forming || (r.stamp && r.stamp.slice(11) < '15:00:00');
    $('bar-day').textContent = r.stamp ? r.day+' · '+(intraday?'盘中 ':'收盘 ')+r.stamp.slice(11,16) : r.day.slice(0,16)+(forming?' · 形成中':'');
    for (const {period, key} of averages) {
      $(key).textContent = period+(minutes?' 周期均线 ':' 日均线 ')+(r[key] === null ? '—' : money(r[key]));
    }
    $('prev-bar').disabled = selected === 0;
    $('next-bar').disabled = selected === rows.length - 1;
    const fields = [['开盘', money(r.open)], ['最高', money(r.high)], ['最低', money(r.low)],
      [intraday ? '最新' : '收盘', money(r.close)], ['成交量（万股）', money(r.volume / 10000)]];
    const offset = history.length - rows.length;
    const hits = divergences.filter(d => d.to - offset === selected);
    if (hits.length) fields.push(['背离', hits.map(d => d.label + '（起点 ' + shortDay(d.fromDay) + '）').join('、')]);
    if (minutes && hits.length) fields.push(['背离确认', hits.map(d => d.confirmedDay.slice(11, 16)).join('、')]);
    if (minutes) {
      for (const d of divergences.filter(d => d.confirmed - offset === selected)) {
        fields.push(['确认背离', d.label + '（极值 ' + d.toDay.slice(11, 16) + '）']);
      }
      for (const turn of turns.filter(t => t.pivot === selected || t.confirmed === selected)) {
        fields.push([turn.pivot === selected ? '转折极值' : '转折确认', turnDescription(turn)]);
      }
    }
    $('bar-data').innerHTML = fields.map(([label, value]) => '<div><dt>'+label+'</dt><dd>'+value+'</dd></div>').join('');
    draw();
  }

  $('chart-kind').onchange = () => {
    minutes = Number($('chart-kind').value);
    $('chart-period').hidden = minutes > 0;
    load();
  };
  if ($('chart-indicator')) $('chart-indicator').onchange = () => { if (rows.length) draw(); };

  /* ---------- 网格参数历史模拟 ---------- */
  function fillSimForm() {
    const g = isHk() ? window.StockApp?.hkGrid?.(stock.code) : config?.grid?.[stock?.code];
    const last = history.at(-1)?.close || saved.quotes?.[stock?.code]?.price || stock?.cost || 10;
    const val = (id, v) => { if ($(id) && document.activeElement !== $(id)) $(id).value = v; };
    val('sim-base', g ? g.base_price : Number(last).toFixed(2));
    val('sim-step', g ? g.step_pct : 3);
    val('sim-shares', g ? g.shares_per_grid : 100);
    val('sim-buy', g ? g.max_buy_grid : 2);
    val('sim-sell', g ? g.max_sell_grid : 2);
  }
  function simConfig() {
    const cfg = {base_price: $('sim-base').valueAsNumber, step_pct: $('sim-step').valueAsNumber,
      shares_per_grid: $('sim-shares').valueAsNumber, max_buy_grid: $('sim-buy').valueAsNumber,
      max_sell_grid: $('sim-sell').valueAsNumber, code: stock.code};
    if ((isHk() && !Core.validHkGrid(cfg)) || !(cfg.base_price > 0) || !(cfg.step_pct > 0) || !Number.isInteger(cfg.shares_per_grid) || cfg.shares_per_grid <= 0 ||
        !Number.isInteger(cfg.max_buy_grid) || cfg.max_buy_grid < 0 || !Number.isInteger(cfg.max_sell_grid) || cfg.max_sell_grid < 0) {
      $('sim-status').textContent = '请填写有效的基准价、步长、每格股数和网格数。'; return;
    }
    return cfg;
  }
  $('hk-grid-enable').onclick = () => {
    const cfg = simConfig();
    if (!isHk() || !cfg) return;
    window.StockApp.setHkGrid(stock.code,cfg);
    $('sim-status').textContent = '已启用港股网格提醒，按下一次有效报价校准格位。';
  };
  $('hk-grid-disable').onclick = () => {
    if (!isHk()) return;
    window.StockApp.setHkGrid(stock.code,null);
    $('sim-status').textContent = '已关闭港股网格提醒。';
  };
  if ($('run-sim')) $('run-sim').onclick = () => {
    if (!history.length || minutes) { $('sim-status').textContent = '请先加载日 K 线。'; return; }
    const cfg = simConfig();
    if (!cfg) return;
    const res = Core.simulateGrid(history, cfg);
    $('sim-status').textContent = '模拟区间 ' + history[0].day + ' ~ ' + history[history.length - 1].day +
      ' · 共 ' + res.trades.length + ' 笔（买 ' + res.buys + ' / 卖 ' + res.sells + '）';
    $('sim-result').innerHTML = '<p>配对收益 '+money(res.realized)+(isHk()?' 港元':' 元')+' · 最大投入资金 '+money(res.maxCapital)+
      (isHk()?' 港元':' 元')+' · 配对 '+res.paired+' 次 · 期末格位 '+(res.finalGrid>=0?'+':'')+res.finalGrid+'</p>'+
      (res.trades.slice(0, 20).map(t => '<div class="notice"><small>'+escapeHtml(t.day)+'</small><div>'+(t.action==='BUY'?'买入':'卖出')+
        ' '+t.grid+' 格 @ '+t.price+' × '+t.shares+' 股</div></div>').join('') || '<p class="empty">该区间未触发网格交易</p>');
  };

  async function load(keep = false, allowDailyFallback = false) {
    const version = ++generation;
    if (!keep) {
      history = [];
      rows = [];
      $('chart-body').hidden = true;
      $('chart-status').textContent = '正在加载 K 线…';
    }
    $('retry-chart').hidden = true;
    try {
      const path = isHk() ? (minutes ? 'hkminutes/' : 'hkhistory/') + stock.code :
        (minutes ? 'minute'+minutes : 'history') + '/' + symbol(stock.code);
      const payload = JSON.parse(await request('api/' + path));
      if (version !== generation) return;
      const pattern = minutes ? /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/ : /^\d{4}-\d{2}-\d{2}$/;
      const raw = isHk() ? StockCore.hkChartBars(payload, stock.code, minutes, cnDay() + ' ' + cnTime()) : payload;
      const data = raw.filter(r => r && pattern.test(r.day)).map(r => ({
        day:r.day, open:+r.open, close:+r.close, high:+r.high, low:+r.low, volume:+r.volume
      })).filter(r => [r.open,r.close,r.high,r.low,r.volume].every(Number.isFinite) &&
        r.low > 0 && r.low <= Math.min(r.open,r.close) && r.high >= Math.max(r.open,r.close) && r.volume >= 0)
        .sort((a,b) => a.day.localeCompare(b.day));
      if (!minutes && !isHk()) mergeQuote(data, saved.quotes[stock.code], cnDay());
      if (!data.length) throw Error('暂无该周期行情');
      const followLatest = !rows.length || selected === rows.length - 1;
      history = data;
      calculateAverages(history);
      updateSignals();
      fillSimForm();
      $('chart-body').hidden = false;
      setPeriod(days, followLatest);
    } catch (error) {
      if (version !== generation) return;
      if (allowDailyFallback && minutes && isHk()) {
        minutes = 0;
        $('chart-kind').value = '0';
        $('chart-period').hidden = false;
        await load();
        if (version + 1 === generation && rows.length) $('chart-status').textContent += ' · 分钟行情暂缺，已显示日线';
        return;
      }
      $('chart-status').textContent = 'K 线加载失败 · ' + error.message;
      $('retry-chart').hidden = false;
    }
  }

  function heldStocks() {
    const stocks = saved.portfolio?.stocks;
    const mainland = stocks?.length ? stocks : config?.portfolio?.filter(r => Number(r.shares) > 0) || [];
    return [...mainland, ...(config?.hkPortfolio || [])].filter(r => r && r.code);
  }
  function renderStockSwitch() {
    const box = $('stock-switch');
    if (!box) return;
    const list = heldStocks();
    const index = list.findIndex(r => r.code === stock?.code);
    const show = list.length > 1 || (list.length === 1 && index < 0);
    box.hidden = !show;
    if (!show) return;
    $('stock-switch-pos').textContent = (index < 0 ? '—' : (index + 1)) + ' / ' + list.length;
  }
  function switchStock(step) {
    const list = heldStocks();
    if (!list.length || !stock) return;
    const index = list.findIndex(r => r.code === stock.code);
    const next = index < 0 ? (step > 0 ? 0 : list.length - 1) : (index + step + list.length) % list.length;
    if (list[next].code === stock.code) return;
    openStock(list[next].code);
  }
  function openStock(code) {
    const held = (saved.portfolio?.stocks || config?.portfolio || []).find(r => r.code === code);
    const watched = (window.StockApp ? (saved.watchRows || []).find(r => r.code === code) : null) || null;
    const hk = config?.hkPortfolio?.find(r => r.code === code);
    if (hk) {
      stock = hk;
      $('stock-position').textContent = '持仓 ' + hk.shares + ' 股 · 成本 ' + hk.cost + ' 港元 · 现价 ' + (window.StockApp?.hkQuote?.(code)?.price ?? '—') + ' 港元';
    } else if (held) {
      stock = held;
      $('stock-position').textContent = '持仓 ' + held.shares + ' 股 · 成本 ' + held.cost + ' 元 · 现价 ' + (saved.quotes?.[code] ? money(saved.quotes[code].price) : '—') + ' 元';
    } else if (held === undefined && config?.portfolio?.some(r => r.code === code)) {
      const row = config.portfolio.find(r => r.code === code);
      stock = row;
      $('stock-position').textContent = '持仓 0 股 · 成本 ' + row.cost + ' 元';
    } else {
      const name = window.StockApp?.watchName?.(code) || watched?.name || (saved.quotes?.[code]?.name) || code;
      stock = {code, name, shares: 0, cost: 0};
      if (isHk()) $('stock-position').textContent = '自选股（未持仓）· 现价 ' + (window.StockApp?.hkQuote?.(code)?.price ?? '—') + ' 港元';
      else $('stock-position').textContent = '自选股（未持仓）· 现价 ' + (saved.quotes?.[code] ? money(saved.quotes[code].price) : '—') + ' 元';
    }
    $('stock-name').textContent = stock.name;
    $('stock-code').textContent = stock.code;
    $('target-settings').hidden = false;
    $('target-unit').textContent = isHk() ? '港元' : '元';
    $('grid-sim').hidden = false;
    $('hk-grid-actions').hidden = !isHk() || !hk;
    $('sim-result').innerHTML = '';
    $('sim-status').textContent = '';
    $('target-settings').open = false;
    $('target-price').value = '';
    $('target-direction').value = 'up';
    $('target-feedback').textContent = '';
    renderTargets();
    renderStockSwitch();
    load(false,true);
  }
  document.addEventListener('click', event => {
    if (dialog.open) return;
    const button = event.target.closest('[data-stock]');
    if (!button) return;
    minutes = DEFAULT_MINUTES;
    if ($('chart-kind')) $('chart-kind').value = String(minutes);
    if ($('chart-indicator')) $('chart-indicator').value = 'MACD';
    if ($('chart-period')) $('chart-period').hidden = minutes > 0;
    dialog.showModal();
    openStock(button.dataset.stock);
  });
  $('prev-stock').onclick = () => switchStock(-1);
  $('next-stock').onclick = () => switchStock(1);
  document.addEventListener('hk-quotes-updated', () => {
    if (dialog.open && isHk()) load(true);
  });
  document.addEventListener('quotes-updated', () => {
    if (!dialog.open || isHk()) return;
    if (minutes) { load(true); return; }
    if (!rows.length) return;
    const followLatest = selected === rows.length - 1;
    if (mergeQuote(history, saved.quotes[stock.code], cnDay())) {
      calculateAverages(history);
      updateSignals();
      setPeriod(days, followLatest);
    }
  });
  dialog.addEventListener('close', () => { generation++; $('chart-overlays').innerHTML = ''; });
  $('close-chart').onclick = () => dialog.close();
  $('retry-chart').onclick = () => load();
  $('prev-bar').onclick = () => select(selected - 1);
  $('next-bar').onclick = () => select(selected + 1);
  canvas.addEventListener('click', event => {
    const rect = canvas.getBoundingClientRect();
    select(Math.floor((event.clientX - rect.left - left) / (rect.width - left - right) * rows.length));
  });
  window.addEventListener('resize', () => { if (dialog.open) draw(); });
})();
