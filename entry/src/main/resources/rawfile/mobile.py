# Input quotes and daily bars come from the phone's native HTTP client.
history = {}
signals = {}
alerts = []
log = lambda msg: None
save_grid_status = lambda: None  # The UI commits a complete tick to local storage.
should_send_email = lambda *args, **kwargs: False

WATCHLIST = []
PCT_STATE = {"day": "", "base": {}, "notified": {}}
_BUILTIN_HOLIDAYS = {2026: set(_CHINA_HOLIDAYS_2026)}
_BUILTIN_WORKDAYS = {2026: set(_CHINA_WORKDAYS_2026)}
HOLIDAYS = {y: set(v) for y, v in _BUILTIN_HOLIDAYS.items()}
WORKDAYS = {y: set(v) for y, v in _BUILTIN_WORKDAYS.items()}
_holiday_warned_year = 0


def _build_calendar(calendar):
    """合并内置节假日表与配置页维护的交易日历（配置按年份追加/覆盖）。"""
    global HOLIDAYS, WORKDAYS
    holidays = {y: set(v) for y, v in _BUILTIN_HOLIDAYS.items()}
    workdays = {y: set(v) for y, v in _BUILTIN_WORKDAYS.items()}
    if not isinstance(calendar, dict):
        calendar = {}
    for key, target in (("holidays", holidays), ("workdays", workdays)):
        items = calendar.get(key)
        for day in items if isinstance(items, list) else []:
            text = str(day)
            if len(text) != 10 or text[4] != "-" or text[7] != "-":
                continue
            try:
                year = int(text[:4])
            except ValueError:
                continue
            target.setdefault(year, set()).add(text)
    HOLIDAYS = holidays
    WORKDAYS = workdays


def mac_notify(title, subtitle, message, event_type):
    alerts.append(title + ' · ' + subtitle)


def _fetch_kline_with_fallback(bs_code, start, end):
    return [r for r in history.get(bs_code.replace('.', ''), []) if start <= r[0] <= end]


def set_watchlist(raw):
    """自选股列表（不持仓，只做信号/到价提醒）。格式 [{"code","name"}]"""
    global WATCHLIST
    try:
        data = json.loads(raw) if raw else []
    except Exception:
        data = []
    seen, items = set(), []
    for item in data if isinstance(data, list) else []:
        if not isinstance(item, dict):
            continue
        code = str(item.get("code", "")).zfill(6)
        if len(code) != 6 or not code.isdigit() or code in seen:
            continue
        seen.add(code)
        items.append({"code": code, "name": str(item.get("name") or code)})
    WATCHLIST = items


def set_pct_state(raw):
    """恢复 ±5% 阶梯提醒的持久化状态（当日基准与已提醒档位）"""
    global PCT_STATE
    try:
        data = json.loads(raw) if raw else {}
    except Exception:
        data = {}
    if not isinstance(data, dict):
        data = {}
    base, notified = {}, {}
    for k, v in (data.get("base") or {}).items():
        try:
            if float(v) > 0:
                base[str(k)] = float(v)
        except Exception:
            pass
    for k, v in (data.get("notified") or {}).items():
        try:
            notified[str(k)] = int(v)
        except Exception:
            pass
    PCT_STATE = {"day": str(data.get("day") or ""), "base": base, "notified": notified}


def is_holiday(today=None):
    """A 股休市日判断：周末（剔除调休补班）+ 按年维护的法定节假日表。"""
    if today is None:
        today = dt.datetime.now(pytz.timezone("Asia/Shanghai")).date()
    s = today.strftime("%Y-%m-%d")
    if s in WORKDAYS.get(today.year, set()):
        return False
    if today.weekday() >= 5:
        return True
    year_holidays = HOLIDAYS.get(today.year)
    if year_holidays is None:
        # 当年节假日表缺失：周末判断仍可靠，工作日按非假日处理（tick 会给出警告）
        return False
    return s in year_holidays


def _calendar_warnings(today):
    if HOLIDAYS.get(today.year) is None:
        return [f"{today.year} 年节假日表未配置，法定节假日可能被误判为交易日，请补充节假日日历"]
    return []


def initialize(config, state):
    global GRID_CONFIG, GRID_STATUS, _holiday_warned_year
    cfg = json.loads(config)
    _build_calendar(cfg.get('calendar'))
    _holiday_warned_year = 0
    GRID_CONFIG = cfg.get('grid') or {}
    GRID_STATUS = json.loads(state) if state else (cfg.get('state') or {})
    if not isinstance(GRID_STATUS, dict):
        GRID_STATUS = {}
    for code in [c for c in list(GRID_STATUS) if c not in GRID_CONFIG]:
        GRID_STATUS.pop(code, None)
    for code, s in GRID_STATUS.items():
        c = GRID_CONFIG[code]
        if abs(s.get('base_price', c['base_price']) - c['base_price']) > .001 or (
                not c.get('step_dynamic', False) and abs(s.get('step_pct', c['step_pct']) - c['step_pct']) > .001):
            s.update(current_grid=None, trades=[], base_price=c['base_price'], step_pct=c['step_pct'])
    g = globals()
    g['PORTFOLIO'] = [dict(p) for p in (cfg.get('portfolio') or [])]
    g['PORTFOLIO_CODES'] = {p['code'] for p in g['PORTFOLIO'] if p.get('shares', 0) > 0}
    g['_HALF_DAY_DATES'] = set(cfg.get('halfDays') or [])


def market_rows(raw_bars, raw_cap):
    bars = json.loads(raw_bars)
    cap = sorted(json.loads(raw_cap[raw_cap.index('['):raw_cap.rindex(']')+1]), key=lambda r:r['date'])
    index = -1
    rows = []
    prev = None
    for b in bars:
        day = b['day']
        while index + 1 < len(cap) and cap[index + 1]['date'] <= day:
            index += 1
        volume, close = float(b['volume']), float(b['close'])
        shares = float(cap[index]['amount']) * 10000 if index >= 0 else 0
        if close > 0 and shares > 0 and volume > 0:
            rows.append([day, float(b['open']), float(b['high']), float(b['low']), close,
                         volume, 0, volume / shares * 100, (close/prev-1)*100 if prev else 0, 0, 0])
            prev = close
    return rows


def analyze(code, name, bars, cap, price):
    history[code_to_sina(code)] = market_rows(bars, cap)
    result = analyze_single_stock_v3(code, name, price or None)
    if result:
        signals[code] = result
    return bool(result)


def analyze_hk(raw, code, price, previous_close, cutoff):
    """使用港股前复权日线和行情源的换手率，沿用持仓策略的点位与信号计算。"""
    data = json.loads(raw).get('data', {}).get('hk' + code, {})
    rows = []
    for bar in data.get('qfqday') or data.get('day') or []:
        if len(bar) < 6 or bar[0] > cutoff:
            continue
        op, close, high, low, volume = map(float, bar[1:6])
        if not (0 < low <= min(op, close) <= max(op, close) <= high and volume > 0):
            continue
        turn = pd.to_numeric(bar[7], errors='coerce') if len(bar) > 7 else np.nan
        pct = (close / rows[-1][4] - 1) * 100 if rows else 0
        rows.append([bar[0], op, high, low, close, volume, 0, turn, pct, 0, 0])
    if len(rows) < 60 or not price or not previous_close:
        return 'null'
    ind = calc_indicators(pd.DataFrame(rows, columns=K_FIELDS.split(',')))
    score = trend_score(price, ind)
    levels = calc_buy_sell(price, ind, score)
    if not levels.get('buy_point'):
        return 'null'
    vol = vol_price_signal((price / previous_close - 1) * 100, ind['vol_ratio'])
    signal = judge_signal(levels['dist_to_buy'], score, ind['vol_ratio'], ind['vol_trend'],
                          vol, ind['turn_5'], levels['true_risk_ratio'])
    if signal in (S_BUY, S_UNDER) and not short_term_momentum_filter(ind)[0]:
        signal = S_WAIT
    return json.dumps(dict(signal=signal, buy=round(levels['buy_point'], 3),
                           sl=round(levels['stop_loss'], 3), tp=round(levels['take_profit1'], 3),
                           barDay=rows[-1][0], buyAlert=signal not in
                           (S_WATCH_WK, S_WATCH_LL, S_TBEAR, S_VBEAR, S_HIGH, S_NOBUY)))


def scan(code, name, bars, cap, day):
    rows = [r for r in market_rows(bars, cap) if day >= r[0] >= (
        dt.date.fromisoformat(day)-dt.timedelta(days=430)).isoformat()]
    if len(rows) < 80 or rows[-1][0] != day:
        return 'null'
    r = run_v40(rows, rows[-1][4], rows[-1][8])
    if not r:
        return 'null'
    close = rows[-1][4]
    risk = r['buy_price'] - r['stop_loss']
    return json.dumps(dict(code=code, name=name, close=close, pct=round(rows[-1][8], 1),
                           distance=round((close / r['buy_price'] - 1) * 100, 1),
                           risk=round((r['take_profit'] - r['buy_price'])/risk, 1) if risk else None, **r),
                      ensure_ascii=False)


def check_and_notify(stocks, prices_map):
    """盘中到价提醒：持仓检查止损/止盈/买入，自选股只检查买入点。"""
    sina_map = {code_to_sina(s["code"]): s for s in stocks}
    found = []
    for sina_code, current in prices_map.items():
        s = sina_map.get(sina_code)
        if not s or current <= 0:
            continue
        code = s["code"]
        # 停牌股：跳过买卖点提醒（缓存旧价可能触发假止损）
        if LAST_PRICE_AGE.get(code, 0) < 0:
            continue
        name = s["name"]
        buy, sl, tp = s["buy"], s["sl"], s["tp"]
        signal = s.get("signal", "")
        holding = code in PORTFOLIO_CODES
        prec = price_precision(code)
        # 离开触发区间后重新布防。30 分钟冷却仍由 should_notify 管理。
        if holding and round(current, prec) > round(sl, prec):
            PRICE_POS_CACHE.pop(f"{code}_止损_pos", None)
        if holding and round(current, prec) < round(tp, prec):
            PRICE_POS_CACHE.pop(f"{code}_止盈_pos", None)
        if holding and round(current, prec) <= round(sl, prec):
            found.append(("止损", code, name, current, sl, signal))
        if holding and round(current, prec) >= round(tp, prec):
            found.append(("止盈", code, name, current, tp, signal))
        if round(current, prec) <= round(buy, prec):
            # 与桌面版一致：观望类信号不提示买入，S_WAIT / S_WATCH 触及买点仍提醒
            downgraded = (S_WATCH_WK, S_WATCH_LL, S_TBEAR, S_VBEAR, S_HIGH, S_NOBUY)
            if signal not in downgraded:
                found.append(("买入", code, name, current, buy, signal))

    priority = {"止损": 0, "止盈": 1, "买入": 2}
    by_code = {}
    for event, code, name, current, target, signal in found:
        if code not in by_code or priority.get(event, 99) < priority.get(by_code[code][0], 99):
            by_code[code] = (event, code, name, current, target, signal)

    notified = []
    for event, code, name, current, target, signal in by_code.values():
        current_r = round(current, price_precision(code))
        target_r = round(target, price_precision(code))
        signal_str = f" [{signal}]" if signal else ""
        last_level = PRICE_POS_CACHE.get(f"{code}_{event}_level", -1)
        should, level = should_notify(event, code, name, current_r, target_r)
        if not should:
            continue
        is_watch = code not in PORTFOLIO_CODES
        tag = "买入提醒[自选]" if (event == "买入" and is_watch) else f"{event}提醒"
        if event == "买入" and level is not None:
            level_label = ["触及买入价", "低于买入价3%+", "低于买入价6%+", "低于买入价9%+"][min(level, 3)]
            if last_level >= 0 and level > last_level + 1:
                for lvl in range(last_level + 1, level):
                    lvl_label = ['触及买入价', '低于买入价3%+', '低于买入价6%+', '低于买入价9%+'][min(lvl, 3)]
                    mac_notify(
                        title=f"⚠️ {tag} {code} {name}{signal_str}",
                        subtitle=f"现价 {current_r:.2f} ↓ 目标 {target_r:.2f} | {lvl_label}",
                        message=f"{name} 补发：已触及买入价 {target_r:.2f}（{lvl_label}）",
                        event_type='买入',
                    )
                    log(f"🔔 买入(补发L{lvl}) → {code} {name} 现价={current_r:.2f} 目标={target_r:.2f} | {lvl_label}{signal_str}")
                    notified.append(('买入', code, name, current_r, target_r, signal))
            mac_notify(
                title=f"⚠️ {tag} {code} {name}{signal_str}",
                subtitle=f"现价 {current_r:.2f} ↓ 目标 {target_r:.2f} | {level_label}",
                message=f"{name} 现价 {current_r:.2f}，已触及买入价 {target_r:.2f}（{level_label}）",
                event_type='买入',
            )
            log(f"🔔 买入 → {code} {name} 现价={current_r:.2f} 目标={target_r:.2f} | {level_label}{signal_str}")
            notified.append(('买入', code, name, current_r, target_r, signal))
        else:
            arrow = "=" if current_r == target_r else ("↑" if current_r > target_r else "↓")
            extra = ""
            if event == "买入" and current_r < target_r:
                discount = (target_r - current_r) / target_r * 100
                extra = f" | 低于买入价{discount:.1f}%"
            mac_notify(
                title=f"⚠️ {tag} {code} {name}{signal_str}",
                subtitle=f"现价 {current_r:.2f} {arrow} {event}价 {target_r:.2f}{extra}",
                message=f"{name} 现价 {current_r:.2f}，已触及{event}价 {target_r:.2f}{extra}",
                event_type=event,
            )
            log(f"🔔 {event} → {code} {name} 现价={current_r:.2f} 目标={target_r:.2f}{extra}{signal_str}")
            notified.append((event, code, name, current_r, target_r, signal))
    return notified


def check_portfolio_pct_change(prices_map, prev_closes=None, day=None):
    """持仓股票相对基准（优先当日昨收）每 ±5% 提醒一次；基准与档位按天持久化。"""
    global PCT_STATE
    today = day or dt.datetime.now(pytz.timezone("Asia/Shanghai")).strftime("%Y-%m-%d")
    if PCT_STATE.get("day") != today:
        PCT_STATE = {"day": today, "base": {}, "notified": {}}
    prev_closes = prev_closes or {}
    result = []
    threshold = 5.0
    for stock in PORTFOLIO:
        if stock.get("shares", 0) <= 0:
            continue
        code = stock["code"]
        name = stock["name"]
        sina_code = code_to_sina(code)
        current = prices_map.get(sina_code, 0)
        if current <= 0:
            continue
        base = PCT_STATE["base"].get(code)
        if not base:
            prev = prev_closes.get(code) or 0
            base = prev if prev > 0 else current
            PCT_STATE["base"][code] = base
        pct_change = (current - base) / base * 100
        abs_pct = abs(pct_change)
        current_level = int(abs_pct // threshold)
        last_level = PCT_STATE["notified"].get(code, 0)
        if current_level > last_level and current_level > 0:
            direction = "📈 上涨" if pct_change > 0 else "📉 下跌"
            level_label = f"{current_level * threshold:.0f}%"
            result.append({
                "code": code,
                "name": name,
                "current_price": current,
                "base_price": base,
                "pct_change": pct_change,
                "level": current_level,
                "direction": direction,
                "change_amount": (current - base) * stock["shares"],
                "level_label": level_label,
            })
            PCT_STATE["notified"][code] = current_level
    return result


def portfolio_valuation(data):
    quotes = json.loads(data)
    prices = {code_to_sina(c): q['price'] for c, q in quotes.items() if q.get('price', 0) > 0}
    return json.dumps(calculate_portfolio(prices), ensure_ascii=False)


def tick(data, now=None):
    quotes = json.loads(data)
    prices = {code_to_sina(c): q['price'] for c, q in quotes.items()}
    portfolio = calculate_portfolio(prices)
    now = now or dt.datetime.now(pytz.timezone('Asia/Shanghai'))
    today = now.strftime('%Y-%m-%d')
    live = {code_to_sina(c): q['price'] for c, q in quotes.items()
            if q['stamp'][:10] == today and '09:30' <= q['stamp'][11:16] <= '15:00'
            and -90 <= (now.replace(tzinfo=None)-dt.datetime.fromisoformat(q['stamp'])).total_seconds() <= 300}
    active = is_trading_time()
    alerts.clear()
    grid_events = []
    for row in portfolio['stocks']:
        code = row['code']
        current = prices.get(code_to_sina(code))
        cfg = GRID_CONFIG.get(code)
        row['signal'] = signals.get(code)
        row['gridInfo'] = None
        if cfg and current:
            if cfg.get('step_dynamic'):
                cfg['step_pct'] = max(calculate_dynamic_step(code, current), round(100/cfg['base_price'], 2))
            if active and code_to_sina(code) in live:
                event = check_grid_trigger(code, row['name'], current)
                if event:
                    direction = '买入' if event[0] == 'BUY' else '卖出'
                    target = get_grid_price(code, event[1])
                    text = (f"{row['name']} {code} · 网格{direction}：现价 {current:.2f} 元，"
                            f"第 {event[1]} 格目标 {target:.2f} 元，每格 {event[3]} 股")
                    alerts.append(text)
                    grid_events.append({
                        "code": code, "name": row['name'], "action": event[0],
                        "grid": event[1], "price": round(current, 3), "shares": event[3],
                        "target": round(target, 3), "text": text,
                    })
        state = GRID_STATUS.get(code, {})
        grid = state.get('current_grid')
        if grid is None and cfg and current:
            grid = grid_at_price(code, current, 0)
        if cfg and grid is not None:
            price_now = current or 0
            buy_level = grid - 1 if grid - 1 >= -cfg['max_buy_grid'] else None
            sell_level = grid + 1 if grid + 1 <= cfg['max_sell_grid'] else None
            row['grid'] = [grid, *next_grid_targets(code, grid, price_now), state.get('total_profit', 0)]
            row['gridInfo'] = {
                "current": grid, "step_pct": cfg.get('step_pct'),
                "buy": ({"level": buy_level, "price": get_grid_price(code, buy_level)} if buy_level is not None else None),
                "sell": ({"level": sell_level, "price": get_grid_price(code, sell_level)} if sell_level is not None else None),
            }
    watch = []
    for item in WATCHLIST:
        code = item['code']
        q = quotes.get(code)
        current = q['price'] if q else prices.get(code_to_sina(code))
        prev = q.get('previousClose') if q else None
        pct = round((current - prev) / prev * 100, 2) if (current and prev) else None
        watch.append({"code": code, "name": item['name'], "price": current, "pct": pct,
                      "signal": signals.get(code), "quote": bool(q)})
    if active:
        check_and_notify(list(signals.values()), live)
    price_alerts = alerts.copy()
    if active:
        prev_closes = {c: q.get('previousClose') for c, q in quotes.items()}
        for item in check_portfolio_pct_change(live, prev_closes, today):
            alerts.append(item['name'] + ' · ' + item['direction'] + ' ' + item['level_label'])
    previous = now.date() - dt.timedelta(days=1)
    while previous.weekday() >= 5 or is_holiday(previous):
        previous -= dt.timedelta(days=1)
    return json.dumps(dict(previousDay=previous.isoformat(), portfolio=portfolio, state=GRID_STATUS, alerts=alerts, priceAlerts=price_alerts,
                           gridEvents=grid_events, watch=watch, pctState=PCT_STATE,
                           warnings=_calendar_warnings(now.date()),
                           liveCodes=[c for c in quotes if active and code_to_sina(c) in live], active=active),
                      ensure_ascii=False)


def report(snapshot):
    import base64
    from io import BytesIO
    from openpyxl import Workbook
    data = json.loads(snapshot)
    book = Workbook()
    for sheet, entries in [(book.active, data['picks']), (book.create_sheet(), data['hits'])]:
        sheet.title = '可买入' if sheet == book.active else '全部买入类信号'
        sheet.append(['代码', '名称', '日期', '收盘', '涨跌幅%', '买入价', '距买点%', '止损价', '止盈价', '盈亏比', '趋势评分', '买入类型', '信号'])
        for r in sorted(entries, key=lambda r: (-r['tscore'], r['distance'])):
            sheet.append([r['code'], r['name'], data['day'], r['close'], r['pct'], r['buy_price'],
                          r['distance'], r['stop_loss'], r['take_profit'], r['risk'], r['tscore'], r['buy_type'], r['signal']])
    buf = BytesIO()
    book.save(buf)
    return base64.b64encode(buf.getvalue()).decode()
