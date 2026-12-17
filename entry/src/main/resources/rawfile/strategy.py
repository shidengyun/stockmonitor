import datetime as dt
import math, time, json
import pandas as pd
import numpy as np
import pytz

K_FIELDS = "date,open,high,low,close,volume,amount,turn,pctChg,peTTM,pbMRQ"

K_NUM_COLS = ["open", "high", "low", "close", "volume", "amount", "turn", "pctChg", "peTTM", "pbMRQ"]

S_BUY      = "可买入"

S_REVERSAL = "反弹买入"

S_UNDER    = "低于买入价"

S_WATCH    = "关注"

S_WATCH_WK = "关注（量能不足）"

S_WATCH_LL = "关注（流动性低）"

S_WAIT     = "等回调"

S_HIGH     = "高位"

S_TBEAR    = "观望（趋势偏弱）"

S_VBEAR    = "观望（放量下跌）"

S_NOBUY    = "观望（无买点）"

VOL_SURGE      = 1.5

VOL_ACTIVE     = 1.2

VOL_SHRINK     = 0.7

VOL_BUILDING   = 1.1

TURN_LOW = 1.5

ATR_STOP = 1.5

ATR_TARGET = 3.0

BUY_OFFSET_STRONG = 0.02

BUY_OFFSET_NORMAL = 0.01

MOMENTUM_MAX_PENALTY = 5

def to_bs_code(code: str) -> str:
    code = str(code).zfill(6)
    if code.startswith(("5", "6", "9")):
        return f"sh.{code}"
    if code.startswith(("8", "4")):
        return f"bj.{code}"  # 北交所
    return f"sz.{code}"

def _is_intraday_session(last_date_str: str) -> bool:
    """最后一根K线是否为今日且当前处于A股交易时段(当日成交量尚未收满)。"""
    now = dt.datetime.now()
    if now.weekday() >= 5:
        return False
    t = now.time()
    if not ((dt.time(9, 30) <= t <= dt.time(11, 30))
            or (dt.time(13, 0) <= t <= dt.time(15, 0))):
        return False
    try:
        return dt.datetime.strptime(last_date_str, "%Y-%m-%d").date() == now.date()
    except Exception:
        return False

def calc_indicators(df: pd.DataFrame) -> dict:
    """从日K DataFrame 计算所有技术指标(含动量)，返回指标字典。"""
    # NaN 防护：关键列去 NaN，避免全链路污染
    df = df.dropna(subset=["close", "high", "low"]).copy()
    if len(df) < 20:
        return {
            "ma20": None, "ma60": None, "ma60_slope": 0,
            "ma60_slope_reliable": False, "ma20_reliable": False,
            "atr": None, "ref_close": None,
            "low_close_20": None, "support_low": None,
            "vol_20": 0, "vol_5": 0, "vol_today": 0,
            "vol_ratio": 1.0, "vol_trend": 1.0,
            "high_250": None, "low_250": None,
            "turn_5": 0, "pe": 0, "pb": 0,
            "gain_in_window": 0,
            "intraday_stripped": False, "last_date": "",
            "ma5": None, "ma10": None,
            "pct_chg_5d": 0, "consecutive_down": 0,
            "dist_to_ma5": 0, "bearish_days_5": 0,
            "pct_chg_today": 0, "max_drop_10d": 0,
            "volatility_spike": False,
        }
    close = df["close"].values
    high = df["high"].values
    low = df["low"].values
    turn = df["turn"].values
    volume = df["volume"].values

    last_date = str(df["date"].iloc[-1]) if "date" in df.columns else ""
    intraday_stripped = False
    if _is_intraday_session(last_date) and len(close) >= 2:
        close, high, low = close[:-1], high[:-1], low[:-1]
        turn, volume = turn[:-1], volume[:-1]
        intraday_stripped = True

    # ── 均线 (NaN安全) ──
    if len(close) < 60:
        ma60 = None
    else:
        ma60 = float(np.nanmean(close[-60:]))
    ma20 = float(np.nanmean(close[-20:])) if len(close) >= 20 else float(np.nanmean(close))
    ma20_reliable = len(close) >= 20

    # MA60斜率：rolling精确计算，基准为20天前
    ma60_slope = 0
    ma60_slope_reliable = False
    if ma60 is not None and len(close) >= 80:
        ma60_series = pd.Series(close).rolling(60).mean()
        ma60_prev = float(ma60_series.iloc[-21])
        if not math.isnan(ma60_prev):
            ma60_slope = (ma60 - ma60_prev) / ma60_prev if ma60_prev > 0 else 0
            ma60_slope_reliable = True

    # ── 支撑与量 ──
    low_close_20 = float(np.nanmin(close[-20:]))
    support_low = float(np.nanmin(low[-20:]))
    vol_20 = float(np.nanmean(volume[-20:]))
    vol_5 = float(np.nanmean(volume[-5:]))
    vol_today = float(volume[-1])
    vol_ratio = vol_today / vol_20 if vol_20 > 0 else 1.0
    vol_trend = vol_5 / vol_20 if vol_20 > 0 else 1.0

    # ── 52周 ──
    n = min(len(high), 250)
    high_250 = float(np.nanmax(high[-n:]))
    low_250 = float(np.nanmin(low[-n:]))

    # ── ATR(14) Wilder 平滑算法 ──
    prev_c = np.concatenate(([close[0]], close[:-1]))
    tr = np.nanmax(np.column_stack([
        high - low,
        np.abs(high - prev_c),
        np.abs(low - prev_c),
    ]), axis=1)
    period = 14
    if len(tr) > period:
        atr = float(np.nanmean(tr[:period]))
        for i in range(period, len(tr)):
            atr = (atr * (period - 1) + tr[i]) / period
    else:
        atr = float(np.nanmean(tr))

    # ── 其他 ──
    gain_in_window = (close[-1] - close[0]) / close[0] * 100
    turn_5 = float(np.nanmean(turn[-5:]))
    pe = float(df["peTTM"].iloc[-1]) if "peTTM" in df.columns else 0
    pb = float(df["pbMRQ"].iloc[-1]) if "pbMRQ" in df.columns else 0

    # ── 短期动量指标 (v4.0 防接飞刀) ──
    ma5 = float(np.nanmean(close[-5:])) if len(close) >= 5 else float(close[-1])
    ma10 = float(np.nanmean(close[-10:])) if len(close) >= 10 else float(close[-1])
    pct_chg_5d = (close[-1] - close[-6]) / close[-6] * 100 if len(close) >= 6 else 0

    # 连续下跌天数
    consecutive_down = 0
    for i in range(len(close) - 1, 0, -1):
        if close[i] < close[i - 1]:
            consecutive_down += 1
        else:
            break

    # 近5日收跌天数
    bearish_days_5 = 0
    lookback = min(5, len(close) - 1)
    for i in range(len(close) - lookback, len(close)):
        if close[i] < close[i - 1]:
            bearish_days_5 += 1

    # 当日涨跌幅
    pct_chg_today = float(df["pctChg"].iloc[-1]) if "pctChg" in df.columns and len(df) > 0 and not pd.isna(df["pctChg"].iloc[-1]) else 0

    # 过去10天最大单日跌幅
    max_drop_10d = 0
    if "pctChg" in df.columns:
        pct_10d = df["pctChg"].iloc[-10:].dropna()
        if len(pct_10d) > 0:
            max_drop_10d = float(np.nanmin(pct_10d))

    # 波动率异常：10日标准差 vs 20日标准差
    volatility_spike = False
    if len(close) >= 20:
        std_10 = float(np.nanstd(close[-10:]))
        std_20 = float(np.nanstd(close[-20:]))
        if std_20 > 0 and std_10 > std_20 * 1.5:
            volatility_spike = True

    # 距MA5偏离（正=高于MA5，负=低于MA5）
    dist_to_ma5 = (close[-1] - ma5) / ma5 * 100 if ma5 > 0 else 0

    # ── v4.0 反弹检测指标 ──
    low_5d = float(np.nanmin(low[-5:])) if len(low) >= 5 else float(np.nanmin(low))
    high_10d = float(np.nanmax(high[-10:])) if len(high) >= 10 else float(np.nanmax(high))
    bounce_from_low_5d = (close[-1] - low_5d) / low_5d * 100 if low_5d > 0 else 0
    drop_from_high_10d = (close[-1] - high_10d) / high_10d * 100 if high_10d > 0 else 0

    # 5日最低收盘价（用收盘价而非最低价，避免盘中影线干扰反弹幅度判断）
    low_close_5d = float(np.nanmin(close[-5:])) if len(close) >= 5 else float(np.nanmin(close))
    bounce_from_low_close_5d = (close[-1] - low_close_5d) / low_close_5d * 100 if low_close_5d > 0 else 0

    # 今日是否阳线
    open_arr = df["open"].values if "open" in df.columns else close
    if len(open_arr) > 0 and intraday_stripped:
        open_arr = open_arr[:-1]
    today_bullish = bool(close[-1] > open_arr[-1]) if len(open_arr) > 0 and len(close) > 0 else False

    return {
        "ma20": ma20, "ma20_reliable": ma20_reliable,
        "ma60": ma60, "ma60_slope": ma60_slope,
        "ma60_slope_reliable": ma60_slope_reliable,
        "low_close_20": low_close_20, "support_low": support_low,
        "vol_20": vol_20, "vol_5": vol_5, "vol_today": vol_today,
        "vol_ratio": vol_ratio, "vol_trend": vol_trend,
        "high_250": high_250, "low_250": low_250,
        "atr": atr, "gain_in_window": gain_in_window,
        "turn_5": turn_5, "pe": pe, "pb": pb,
        "ref_close": float(close[-1]),
        "intraday_stripped": intraday_stripped,
        "last_date": last_date,
        # 动量指标
        "ma5": ma5, "ma10": ma10,
        "pct_chg_5d": pct_chg_5d,
        "consecutive_down": consecutive_down,
        "dist_to_ma5": dist_to_ma5,
        "bearish_days_5": bearish_days_5,
        "pct_chg_today": pct_chg_today,
        "max_drop_10d": max_drop_10d,
        "volatility_spike": volatility_spike,
        # v4.0 反弹检测指标
        "low_5d": low_5d,
        "high_10d": high_10d,
        "bounce_from_low_5d": bounce_from_low_5d,
        "drop_from_high_10d": drop_from_high_10d,
        "today_bullish": today_bullish,
        "low_close_5d": low_close_5d,
        "bounce_from_low_close_5d": bounce_from_low_close_5d,
    }

def trend_score(price: float, ind: dict) -> int:
    """评分: 现价>MA20 +1, MA20>MA60 +1, MA60斜率>0(可靠) +1"""
    score = 0
    if ind.get("ma20_reliable", True) and ind["ma20"] is not None and price > ind["ma20"]:
        score += 1
    if ind.get("ma60") is not None and ind["ma20"] > ind["ma60"]:
        score += 1
    if ind.get("ma60_slope_reliable", False) and ind["ma60_slope"] > 0:
        score += 1
    return score

def calc_buy_sell(price: float, ind: dict, tscore: int) -> dict:
    """
    v4.0 策略优化:
    - 强趋势(3分): 买点上移到 MA20下方，避免踏空龙头股
    - 正常趋势(2分): MA60与20日低点取优，MA60缺失时退化
    - 弱趋势(0-1分): 不调整，保持保守
    - 止损: buy_point - 1.5*ATR，下限2.5%且至少0.5ATR
    - 止盈: buy_point + 3.0*ATR（止损被cap后同步缩放）
    - 除零保护: denom > 0.01
    """
    atr = ind["atr"]
    ma20 = ind["ma20"]
    ma60 = ind["ma60"]
    low_close_20 = ind["low_close_20"]

    # ── 买点：趋势分层 ──
    if tscore >= 3:
        buy_point = ma20 * (1 - BUY_OFFSET_STRONG)
        buy_basis = "MA20下2%"
    elif tscore >= 2:
        if ma60 is not None:
            support1 = ma60 * (1 - BUY_OFFSET_NORMAL)
            support2 = low_close_20 + 0.1 * atr
            buy_point = max(support1, support2)
            buy_basis = "MA60下1%/20日低"
        else:
            buy_point = low_close_20 + 0.3 * atr
            buy_basis = "20日低+0.3ATR(MA60缺失)"
    else:
        buy_point = low_close_20 + 0.3 * atr
        buy_basis = "20日低+0.3ATR"

    if buy_point <= 0:
        return {
            "buy_point": None, "stop_loss": None,
            "take_profit1": None, "take_profit2": None,
            "risk": None, "risk_level": None,
            "buy_basis": buy_basis,
            "dist_to_buy": None, "dist_to_stop": None,
            "true_risk_ratio": None, "buy_point_status": None,
        }

    # ── 止损 ──
    stop_loss = buy_point - ATR_STOP * atr
    risk = buy_point - stop_loss
    risk_capped = False

    # 下限保护：止损宽度至少 2.5% 且至少 0.5 ATR
    min_risk = buy_point * 0.025
    if risk < min_risk and risk < 0.5 * atr:
        risk = min_risk
        stop_loss = buy_point - risk
        risk_capped = True

    # 上限保护：最大止损18%
    max_risk = buy_point * 0.18
    if risk > max_risk:
        risk = max_risk
        stop_loss = buy_point - risk
        risk_capped = True

    if stop_loss < 0.01:
        stop_loss = 0.01
        risk = buy_point - stop_loss
        risk_capped = True

    # ── 止盈（止损被cap后同步缩放，保持盈亏比一致）──
    if risk_capped:
        take_profit1 = buy_point + ATR_TARGET * (risk / ATR_STOP)
    else:
        take_profit1 = buy_point + ATR_TARGET * atr

    take_profit2 = round(ma20 * 1.02, 2)
    if take_profit2 < buy_point:
        take_profit2 = round(buy_point * 1.02, 2)
    tp1_r = round(take_profit1, 2)
    if take_profit2 <= tp1_r:
        take_profit2 = tp1_r

    # ── 距离计算 ──
    dist_to_buy = (price - buy_point) / buy_point * 100
    dist_to_stop = (price - stop_loss) / stop_loss * 100

    # ── 真实盈亏比与状态 ──
    buy_point_status = None
    if price > stop_loss:
        denom = price - stop_loss
        if denom > 0.01:
            true_risk_ratio = round((take_profit1 - price) / denom, 2)
        else:
            true_risk_ratio = 999.0
        if true_risk_ratio < 0:
            buy_point_status = "已超止盈"
        elif true_risk_ratio > 50:
            buy_point_status = "风险比极高"
        elif price < buy_point:
            buy_point_status = "已破买点"
    else:
        true_risk_ratio = None
        buy_point_status = "已破止损"

    # 风险评级: 基于调整后的实际止损幅度
    actual_risk_pct = (buy_point - stop_loss) / buy_point
    risk_level = "高" if actual_risk_pct > 0.15 else "中" if actual_risk_pct > 0.08 else "低"

    return {
        "buy_point": buy_point, "stop_loss": stop_loss,
        "take_profit1": take_profit1, "take_profit2": take_profit2,
        "risk": risk, "risk_level": risk_level,
        "buy_basis": buy_basis,
        "dist_to_buy": dist_to_buy,
        "dist_to_stop": dist_to_stop,
        "true_risk_ratio": true_risk_ratio,
        "buy_point_status": buy_point_status,
    }

def detect_bottom_reversal(ind: dict) -> tuple:
    """
    v4.0 左侧底部反弹检测。
    在暴跌后出现首个放量阳线时，判定为反弹买入机会。
    解决"跌时不让买、涨完才放行"的系统性缺陷。

    返回 (is_reversal: bool, info: str)
    """
    pct_today = ind.get("pct_chg_today", 0)
    vol_ratio = ind.get("vol_ratio", 1.0)
    pct_chg_5d = ind.get("pct_chg_5d", 0)
    max_drop_10d = ind.get("max_drop_10d", 0)
    dist_to_ma5 = ind.get("dist_to_ma5", 0)
    consecutive_down = ind.get("consecutive_down", 0)
    bounce_from_low = ind.get("bounce_from_low_close_5d", 0)
    today_bullish = ind.get("today_bullish", False)

    # ── 条件1: 近期超卖（至少满足一项）──
    oversold = (
        pct_chg_5d < -8.0
        or max_drop_10d < -8.0
        or dist_to_ma5 < -5.0
        or consecutive_down >= 3
    )

    # ── 条件2: 今日反弹确认（至少满足一项）──
    reversal_today = (
        (pct_today > 3.0 and vol_ratio >= 1.2)
        or (pct_today > 5.0 and today_bullish)
        or pct_today > 9.0
    )

    # ── 条件3: 未追高（从5日最低收盘价反弹不超过15%）──
    not_chasing = bounce_from_low <= 15.0

    is_reversal = oversold and reversal_today and not_chasing

    if is_reversal:
        parts = []
        if pct_chg_5d < -8.0:
            parts.append(f"5日跌{pct_chg_5d:.1f}%")
        if max_drop_10d < -8.0:
            parts.append(f"单日最大跌{max_drop_10d:.1f}%")
        if dist_to_ma5 < -5.0:
            parts.append(f"低于MA5 {dist_to_ma5:.1f}%")
        if consecutive_down >= 3:
            parts.append(f"连跌{consecutive_down}天")
        parts.append(f"今日涨{pct_today:.1f}%")
        parts.append(f"量比{vol_ratio:.1f}")
        parts.append(f"从低点反弹{bounce_from_low:.1f}%")
        return True, "、".join(parts)

    return False, ""

def detect_chase_high(ind: dict) -> tuple:
    """
    v4.0 追高检测：从5日最低收盘价反弹超过15%时标记追高，防止在反弹末端买入。

    返回 (is_chasing: bool, reason: str)
    """
    bounce_from_low = ind.get("bounce_from_low_close_5d", 0)
    pct_today = ind.get("pct_chg_today", 0)

    if bounce_from_low > 25.0:
        return True, f"从5日低点反弹{bounce_from_low:.1f}%严重追高"
    if bounce_from_low > 15.0 and pct_today > 0:
        return True, f"从5日低点反弹{bounce_from_low:.1f}%追高"

    return False, ""

def calc_reversal_buy_sell(ind: dict) -> dict:
    """
    v4.0 反弹买入的买卖点计算：
    - 买入价: 今日收盘价（现价即买点）
    - 止损价: 5日最低价 - 0.5*ATR（紧凑止损）
    - 止盈价: 买入价 + 2 * (买入价 - 止损价)（1:2盈亏比）
    """
    atr = ind["atr"]
    low_5d = ind.get("low_5d", ind["support_low"])
    ref_close = ind.get("ref_close", 0)

    if ref_close <= 0 or atr is None or atr <= 0:
        return {
            "buy_point": None, "stop_loss": None,
            "take_profit1": None, "take_profit2": None,
            "risk": None, "risk_level": None,
            "buy_basis": "反弹买入(现价)",
            "dist_to_buy": None, "dist_to_stop": None,
            "true_risk_ratio": None, "buy_point_status": None,
        }

    buy_point = ref_close
    stop_loss = low_5d - 0.5 * atr

    risk = buy_point - stop_loss

    # 止损下限保护：至少3%
    min_risk = buy_point * 0.03
    if risk < min_risk:
        risk = min_risk
        stop_loss = buy_point - risk

    # 止损上限保护：最多15%
    max_risk = buy_point * 0.15
    if risk > max_risk:
        risk = max_risk
        stop_loss = buy_point - risk

    take_profit1 = buy_point + 2 * risk

    dist_to_buy = 0.0
    dist_to_stop = (buy_point - stop_loss) / stop_loss * 100 if stop_loss > 0 else None

    denom = buy_point - stop_loss
    true_risk_ratio = round((take_profit1 - buy_point) / denom, 2) if denom > 0.01 else 999.0

    actual_risk_pct = (buy_point - stop_loss) / buy_point
    risk_level = "高" if actual_risk_pct > 0.15 else "中" if actual_risk_pct > 0.08 else "低"

    return {
        "buy_point": buy_point, "stop_loss": stop_loss,
        "take_profit1": take_profit1, "take_profit2": take_profit1,
        "risk": risk, "risk_level": risk_level,
        "buy_basis": "反弹买入(现价)",
        "dist_to_buy": dist_to_buy,
        "dist_to_stop": dist_to_stop,
        "true_risk_ratio": true_risk_ratio,
        "buy_point_status": "反弹买入",
    }

PCT_UP_THRESH   = 1.0

PCT_DOWN_THRESH = -1.0

def vol_price_signal(pct_chg: float, vol_ratio: float) -> str:
    if pct_chg > PCT_UP_THRESH:
        price_up = True
    elif pct_chg < PCT_DOWN_THRESH:
        price_up = False
    else:
        price_up = None

    if price_up is None:
        if vol_ratio >= VOL_SURGE:
            return "放量平盘"
        elif vol_ratio < VOL_SHRINK:
            return "缩量平盘"
        else:
            return "平量"

    if vol_ratio >= VOL_SURGE and price_up:
        return "放量上涨"
    elif vol_ratio >= VOL_ACTIVE and price_up:
        return "温和放量"
    elif vol_ratio < VOL_SHRINK and price_up:
        return "缩量上涨"
    elif vol_ratio >= VOL_SURGE and not price_up:
        return "放量下跌"
    elif vol_ratio >= VOL_ACTIVE and not price_up:
        return "温和放量下跌"
    elif vol_ratio < VOL_SHRINK and not price_up:
        return "缩量下跌"
    else:
        return "平量"

def judge_signal(dist_to_buy: float, tscore: int,
                 vol_ratio: float, vol_trend: float,
                 vol_signal: str, turn_5: float,
                 true_risk_ratio: float) -> str:
    """
    v4.0 信号判断:
    - 已破止损 → 趋势偏弱
    - 已超止盈 → 高位
    - 风险比极高(>50) → 等回调
    - 强趋势股(3分)放宽距离阈值
    - 盈亏比不足1:1降级
    """
    # ── 第一步: 已破止损/已超止盈/风险比极高 ──
    if true_risk_ratio is None:
        return S_TBEAR   # 已破止损
    if true_risk_ratio < 0:
        return S_HIGH    # 已超止盈
    if true_risk_ratio > 50:
        return S_WAIT    # 风险比极高

    if dist_to_buy is None:
        return S_NOBUY

    # ── 第二步: 距离初判 (强趋势股放宽阈值) ──
    if tscore >= 3:
        if dist_to_buy < 0:
            signal = S_UNDER
        elif dist_to_buy <= 5:
            signal = S_BUY
        elif dist_to_buy <= 8:
            signal = S_WATCH
        elif dist_to_buy <= 15:
            signal = S_WAIT
        else:
            signal = S_HIGH
    else:
        if dist_to_buy < 0:
            signal = S_UNDER
        elif dist_to_buy <= 2:
            signal = S_BUY
        elif dist_to_buy <= 5:
            signal = S_WATCH
        elif dist_to_buy <= 15:
            signal = S_WAIT
        else:
            signal = S_HIGH

    # ── 第二点五步: 盈亏比不足 1:1 降级 ──
    if 0 < true_risk_ratio < 1 and signal in (S_BUY, S_UNDER):
        signal = S_WATCH

    # ── 第三步: 趋势评分过滤 ──
    if signal in (S_BUY, S_UNDER, S_WATCH, S_WAIT):
        if tscore <= 0:
            signal = S_TBEAR
        elif tscore == 1:
            if signal == S_BUY:
                signal = S_WATCH
            elif signal == S_UNDER:
                signal = S_TBEAR
            elif signal == S_WAIT:
                signal = S_HIGH

    # ── 第四步: 量能过滤 ──
    if signal in (S_BUY, S_UNDER, S_WATCH, S_WAIT):
        if vol_signal == "放量下跌":
            signal = S_WATCH_WK if tscore >= 2 else S_VBEAR
        elif vol_signal == "温和放量下跌":
            signal = S_WATCH_WK
        elif vol_ratio < VOL_ACTIVE and vol_trend < VOL_BUILDING:
            if signal in (S_BUY, S_UNDER, S_WATCH):
                signal = S_WATCH_WK

    # ── 第五步: 换手率过滤 ──
    if signal in (S_BUY, S_UNDER, S_WATCH):
        if np.isnan(turn_5) or turn_5 < TURN_LOW:
            signal = S_WATCH_LL

    return signal

def short_term_momentum_filter(ind: dict) -> tuple:
    """
    短期动量过滤：扣分 > MOMENTUM_MAX_PENALTY(5) 不通过。
    返回 (通过: bool, 原因: str)
    """
    dist_ma5 = ind.get("dist_to_ma5", 0)
    consecutive_down = ind.get("consecutive_down", 0)
    pct_chg_5d = ind.get("pct_chg_5d", 0)
    ma5 = ind.get("ma5")
    ma10 = ind.get("ma10")
    ref_close = ind.get("ref_close")

    reasons = []
    penalty = 0

    # 1. 连续下跌 ≥5天 → 扣2分，≥3天 → 扣1分
    if consecutive_down >= 5:
        reasons.append(f"连续下跌{consecutive_down}天[严重]")
        penalty += 2
    elif consecutive_down >= 3:
        reasons.append(f"连续下跌{consecutive_down}天")
        penalty += 1

    # 2. 价格低于MA5超3% → 扣2分，超2% → 扣1分
    if dist_ma5 < -3.0:
        reasons.append(f"低于MA5 {dist_ma5:.1f}%[严重]")
        penalty += 2
    elif dist_ma5 < -2.0:
        reasons.append(f"低于MA5 {dist_ma5:.1f}%")
        penalty += 1

    # 3. 5日跌幅超10% → 扣2分，超8% → 扣1分
    if pct_chg_5d < -10.0:
        reasons.append(f"5日跌幅 {pct_chg_5d:.1f}%[严重]")
        penalty += 2
    elif pct_chg_5d < -8.0:
        reasons.append(f"5日跌幅 {pct_chg_5d:.1f}%")
        penalty += 1

    # 4. 价格低于MA10超5% → 扣2分，超3% → 扣1分
    if ma10 is not None and ref_close is not None and ma10 > 0:
        dist_ma10 = (ref_close - ma10) / ma10 * 100
        if dist_ma10 < -5.0:
            reasons.append(f"低于MA10 {dist_ma10:.1f}%[严重]")
            penalty += 2
        elif dist_ma10 < -3.0:
            reasons.append(f"低于MA10 {dist_ma10:.1f}%")
            penalty += 1

    # 5. 近5日≥4天收跌 → 扣2分，≥3天 → 扣1分
    bearish = ind.get("bearish_days_5", 0)
    if bearish >= 4:
        reasons.append(f"近5日{bearish}天收跌[严重]")
        penalty += 2
    elif bearish >= 3:
        reasons.append(f"近5日{bearish}天收跌")
        penalty += 1

    # 6. 当日涨幅>7% → 扣2分，>5% → 扣1分（追高）
    pct_today = ind.get("pct_chg_today", 0)
    if pct_today > 7.0:
        reasons.append(f"当日涨幅{pct_today:.1f}%追高[严重]")
        penalty += 2
    elif pct_today > 5.0:
        reasons.append(f"当日涨幅{pct_today:.1f}%追高")
        penalty += 1

    # 7. 近10日最大单日跌幅>10% → 扣2分，>8.5% → 扣1分
    max_drop = ind.get("max_drop_10d", 0)
    if max_drop < -10.0:
        reasons.append(f"最大单日跌幅{max_drop:.1f}%[严重]")
        penalty += 2
    elif max_drop < -8.5:
        reasons.append(f"最大单日跌幅{max_drop:.1f}%")
        penalty += 1

    # 8. 波动率异常放大 → 扣1分
    if ind.get("volatility_spike", False):
        reasons.append("波动率异常放大")
        penalty += 1

    # 9. v4.0 从5日最低收盘价反弹过多 -> 追高
    bounce_from_low = ind.get("bounce_from_low_close_5d", 0)
    if bounce_from_low > 25.0:
        reasons.append(f"从低点反弹{bounce_from_low:.1f}%追高[严重]")
        penalty += 2
    elif bounce_from_low > 15.0:
        reasons.append(f"从低点反弹{bounce_from_low:.1f}%追高")
        penalty += 1

    ok = penalty <= MOMENTUM_MAX_PENALTY
    reason_str = "、".join(reasons) if reasons else "通过"
    if not ok:
        reason_str = f"[扣{penalty}分] " + reason_str
    return ok, reason_str

_to_bs_code = to_bs_code
_calc_indicators = calc_indicators
_trend_score = trend_score
_calc_buy_sell = calc_buy_sell
_vol_price_signal = vol_price_signal
_judge_signal = judge_signal
_short_term_momentum_filter = short_term_momentum_filter
_detect_bottom_reversal = detect_bottom_reversal
_detect_chase_high = detect_chase_high
_calc_reversal_buy_sell = calc_reversal_buy_sell

def price_precision(code: str) -> int:
    """根据股票代码返回价格精度（科创板/北交所/ETF 3位，其余2位）"""
    code = str(code).zfill(6)
    if code.startswith("4") or code.startswith("8"):
        return 3  # 北交所 0.001 元
    if code.startswith("68"):
        return 3  # 科创板 0.001 元（部分0.005元，保守取3位）
    if code.startswith(("50", "51", "56", "159")):
        return 3  # ETF（上证50xxxx/51xxxx/56xxxx，深证159xxx）0.001 元
    return 2

SESSION_START = "09:30"

SESSION_END   = "15:00"

_HALF_DAY_DATES = {
    # "2026-02-16",  # 春节前最后一个交易日（示例，以实际公告为准）
}

NOTIFY_CACHE = {}

PRICE_POS_CACHE = {}

LAST_PRICE_CACHE = {}

LAST_PRICE_AGE = {}

PRICE_PCT_BASE = {}

PRICE_PCT_NOTIFIED = {}

def analyze_single_stock_v3(code, name, live_price=None):
    """v4.0: K线拉取自己处理，算法委托给 _analyze_108"""
    cn_tz = pytz.timezone("Asia/Shanghai")
    cn_today = dt.datetime.now(cn_tz).date()
    end_date = cn_today.strftime("%Y-%m-%d")
    start_date = (cn_today - dt.timedelta(days=120)).strftime("%Y-%m-%d")

    bs_code = _to_bs_code(code)
    rows = _fetch_kline_with_fallback(bs_code, start_date, end_date)
    if len(rows) < 60:
        code_str = str(code).zfill(6)
        if code_str.startswith(("51", "15", "16", "58")) or "ETF" in str(name).upper():
            log(f"⚠️ ETF/基金 {code} {name} K线数据不足({len(rows)}条)，无法生成买卖点，网格仍正常运行")
        return None

    df = pd.DataFrame(rows, columns=K_FIELDS.split(","))
    df[K_NUM_COLS] = df[K_NUM_COLS].apply(pd.to_numeric, errors="coerce")

    close = df["close"].values
    prev_close = float(df["close"].iloc[-2]) if len(close) > 1 else float(close[-1])

    if live_price is None:
        price = float(close[-1])
        pct_chg = (price - prev_close) / prev_close * 100 if prev_close > 0 else 0
    else:
        price = live_price
        pct_chg = (price - prev_close) / prev_close * 100 if prev_close > 0 else 0

    if price <= 0 or np.isnan(price):
        return None

    ind = _calc_indicators(df)
    if ind.get("high_250") is None or ind.get("low_250") is None:
        return None

    tscore = _trend_score(price, ind)
    bsp = _calc_buy_sell(price, ind, tscore)
    if bsp.get("buy_point") is None:
        return None

    buy_point = bsp["buy_point"]
    stop_loss = bsp["stop_loss"]
    take_profit1 = bsp["take_profit1"]
    vol_signal = _vol_price_signal(pct_chg, ind["vol_ratio"])

    signal = _judge_signal(
        bsp["dist_to_buy"], tscore, ind["vol_ratio"], ind["vol_trend"],
        vol_signal, ind["turn_5"], bsp["true_risk_ratio"],
    )

    # v4.0 短期动量过滤：接飞刀保护
    if signal in (S_BUY, S_UNDER):
        mom_ok, mom_reason = _short_term_momentum_filter(ind)
        if not mom_ok:
            signal = S_WAIT

    return {
        "code": code,
        "name": name,
        "price": round(price, 2),
        "buy": round(buy_point, 2),
        "sl": round(stop_loss, 2),
        "tp": round(take_profit1, 2),
        "signal": signal,
        "trend_score": tscore,
        "vol_signal": vol_signal,
        "risk_level": bsp.get("risk_level", "中"),
        "buy_basis": bsp.get("buy_basis", ""),
    }

def get_grid_price(code, grid_num):
    """计算第N格的价格：grid_num=0是基准价，负数是低于基准价的买入格，正数是高于基准价的卖出格"""
    cfg = GRID_CONFIG.get(code)
    if not cfg:
        return None
    precision = 3 if code.startswith(("15", "16", "51", "56", "58")) else 2
    return round(cfg["base_price"] * (1 + grid_num * cfg["step_pct"] / 100), precision)

def grid_at_price(code, current_price, current_grid):
    cfg = GRID_CONFIG[code]
    if current_price >= get_grid_price(code, current_grid):
        sell_grids = range(cfg["max_sell_grid"], current_grid, -1)
        return next((grid for grid in sell_grids if current_price >= get_grid_price(code, grid)), current_grid)
    buy_grids = range(-cfg["max_buy_grid"], current_grid)
    return next((grid for grid in buy_grids if current_price <= get_grid_price(code, grid)), current_grid)

def next_grid_targets(code, current_grid, current_price):
    cfg = GRID_CONFIG[code]

    def format_target(grid):
        if not -cfg["max_buy_grid"] <= grid <= cfg["max_sell_grid"]:
            return "—"
        price = get_grid_price(code, grid)
        if current_price <= 0:
            return f"{price:.2f}"
        change = (price - current_price) / current_price * 100
        return f"{price:.2f} ({change:+.1f}%)"

    return format_target(current_grid - 1), format_target(current_grid + 1)

def check_grid_trigger(code, name, current_price):
    """检查是否触发网格交易
    核心逻辑：必须完成完整T回合（买+卖配对）才算收益
    返回: None 或 ("BUY"|"SELL", grid_num, trigger_price, shares, profit, is_T_complete)
    """
    cfg = GRID_CONFIG.get(code)
    if not cfg or cfg["shares_per_grid"] == 0:
        return None

    shares = cfg["shares_per_grid"]

    # 初始化该股状态：用当前价反推 current_grid，避免启动时从0逐格补齐产生虚假记录
    if code not in GRID_STATUS:
        initial_grid = grid_at_price(code, current_price, 0)
        GRID_STATUS[code] = {
            "current_grid": initial_grid, "total_profit": 0, "trades": [],
            "base_price": cfg["base_price"], "step_pct": cfg["step_pct"],
        }
        save_grid_status()
        log(f"📐 网格初始化 {code} current_grid={initial_grid} (现价 {current_price:.2f})")
    status = GRID_STATUS[code]
    current_grid = status["current_grid"]
    # 参数变更后 current_grid 可能为 None，用当前价重新校准
    if current_grid is None:
        current_grid = grid_at_price(code, current_price, 0)
        status["current_grid"] = current_grid
        save_grid_status()
        log(f"📐 网格重新校准 {code} current_grid={current_grid} (现价 {current_price:.2f})")

    target_grid = grid_at_price(code, current_price, current_grid)

    # 检查是否有未配对的交易（计算已实现收益）
    def calculate_realized_profit():
        """检查是否有配对完成的T回合，计算收益"""
        buys = []
        sells = []
        for t in status["trades"]:
            if t["action"] == "BUY" and not t.get("paired", False):
                buys.append(t)
            elif t["action"] == "SELL" and not t.get("paired", False):
                sells.append(t)

        # 简单配对：按时间顺序 FIFO 一买一卖（不保证格位对应，跳空时利润可能跨格计算）
        # 设计取舍：优先保证配对逻辑简单可审计，精确格位对应需额外状态机
        total_new_profit = 0
        paired_count = 0
        while buys and sells:
            b = buys[0]
            s = sells[0]
            if b["shares"] != s["shares"]:
                # 股数不匹配（配置变更导致），只弹股数小的保留大的，避免丢订单
                # 同时记录阻塞状态，防止配对管线长期停摆
                unmatched_count = len(buys) + len(sells)
                log(f"⚠️ 网格配对股数不匹配(BUY={b['shares']}, SELL={s['shares']})，弹小留大 | 未配对订单: {unmatched_count}")
                if unmatched_count > 50:
                    log(f"🚨 {code} 网格未配对订单堆积({unmatched_count}笔)，可能配对管线阻塞，请检查配置")
                # 如果股数不匹配订单超过 24 小时仍未配对，强制丢弃防止管线阻塞
                _ts = b.get("_ts")
                if _ts is not None and time.time() - _ts > 86400:  # _ts 为 None 时保留（兼容旧数据），有 _ts 才判超时
                    log(f"⏰ {code} 未配对订单超时24h，强制丢弃 BUY@{b['price']:.2f} grid={b['grid']}")
                    buys.pop(0)
                    continue
                _ts_s = s.get("_ts")
                if _ts_s is not None and time.time() - _ts_s > 86400:
                    log(f"⏰ {code} 未配对订单超时24h，强制丢弃 SELL@{s['price']:.2f} grid={s['grid']}")
                    sells.pop(0)
                    continue
                if b["shares"] < s["shares"]:
                    buys.pop(0)  # 小股数买入已用完，弹出
                else:
                    sells.pop(0)  # 小股数卖出已用完，弹出
                continue
            buys.pop(0)
            sells.pop(0)
            profit = (s["price"] - b["price"]) * b["shares"]
            b["paired"] = True
            s["paired"] = True
            total_new_profit += profit
            paired_count += 1

        if paired_count > 0:
            status["total_profit"] += total_new_profit
            # 清理已配对记录，防止列表单向增长（pop(0) O(n) 累积变慢）
            status["trades"] = [t for t in status["trades"] if not t.get("paired", False)]
            return total_new_profit, paired_count

        # 硬 cap：未配对 trades 超过 200 条截断最老的，防止长期阴跌股无限膨胀
        if len(status["trades"]) > 200:
            status["trades"] = status["trades"][-200:]
            log(f"⚠️ {code} 未配对交易超 200 条，已截断最老记录")
        # 定期清理超过 30 天的未配对交易，防止单向市场下内存泄漏
        cutoff = time.time() - 30 * 86400
        old_count = len(status["trades"])
        valid_trades = []
        cn_tz = pytz.timezone("Asia/Shanghai")
        for t in status["trades"]:
            try:
                # 使用东八区解析交易时间，避免跨时区部署时时间偏差
                trade_dt = dt.datetime.strptime(t["time"], "%Y-%m-%d %H:%M:%S")
                trade_dt = cn_tz.localize(trade_dt)
                if trade_dt.timestamp() > cutoff:
                    valid_trades.append(t)
            except (ValueError, KeyError):
                continue  # 跳过格式异常的交易记录
        status["trades"] = valid_trades
        if len(status["trades"]) < old_count:
            log(f"🧹 {code} 清理 {old_count - len(status['trades'])} 笔过期未配对交易（>30天）")

        return 0, 0

    # 价格上涨，触发卖出（从低位走到高位）
    if target_grid > current_grid:
        t_completed_profit = 0
        t_completed_count = 0

        # 跨格跳空：记录所有经过的中间格位，确保配对完整性
        for g in range(current_grid + 1, target_grid + 1):
            status["trades"].append({
                "time": time.strftime("%Y-%m-%d %H:%M:%S"),
                "_ts": time.time(),  # Unix 时间戳用于超时判断
                "action": "SELL",
                "grid": g,
                "price": current_price,  # 实际成交价，收益计算以此为准
                "theoretical": get_grid_price(code, g),  # 理论格位价，仅用于参考
                "shares": shares,
                "profit": 0,
                "paired": False
            })
        log(f"📐 {code} 网格跳空: {current_grid:+d}→{target_grid:+d}（已记录{target_grid - current_grid}格）")

        t_completed_profit, t_completed_count = calculate_realized_profit()
        status["current_grid"] = target_grid
        save_grid_status()
        is_T_complete = t_completed_count > 0
        return ("SELL", target_grid, current_price, shares, status["total_profit"], is_T_complete, t_completed_profit)

    # 价格下跌，触发买入（从高位走到低位）
    elif target_grid < current_grid:
        t_completed_profit = 0
        t_completed_count = 0

        # 跨格跳空：记录所有经过的中间格位，确保配对完整性
        for g in range(current_grid - 1, target_grid - 1, -1):
            status["trades"].append({
                "time": time.strftime("%Y-%m-%d %H:%M:%S"),
                "_ts": time.time(),  # Unix 时间戳用于超时判断
                "action": "BUY",
                "grid": g,
                "price": current_price,  # 实际成交价，收益计算以此为准
                "theoretical": get_grid_price(code, g),  # 理论格位价，仅用于参考
                "shares": shares,
                "profit": 0,
                "paired": False
            })
        log(f"📐 {code} 网格跳空: {current_grid:+d}→{target_grid:+d}（已记录{current_grid - target_grid}格）")

        t_completed_profit, t_completed_count = calculate_realized_profit()
        status["current_grid"] = target_grid
        save_grid_status()
        is_T_complete = t_completed_count > 0
        return ("BUY", target_grid, current_price, shares, status["total_profit"], is_T_complete, t_completed_profit)

    # 即使不跨格，也执行过期交易清理（防止横盘股 trades 列表无限膨胀）
    t_profit, t_count = calculate_realized_profit()
    if t_count > 0:
        save_grid_status()  # 配对成功后持久化，避免横盘期间收益丢失
    return None

def check_portfolio_pct_change(prices_map):
    """检查持仓股票涨跌幅，达到±5%时发出提醒（和网格提醒一样的形式）
    以脚本启动时的价格为基准，每涨跌5%提醒一次
    """
    alerts = []
    threshold = 5.0  # 5%阈值

    for stock in PORTFOLIO:
        if stock["shares"] <= 0:
            continue
        code = stock["code"]
        name = stock["name"]
        sina_code = code_to_sina(code)
        current = prices_map.get(sina_code, 0)
        if current <= 0:
            continue

        # 首次初始化基准价
        if code not in PRICE_PCT_BASE:
            PRICE_PCT_BASE[code] = current
            continue

        base_price = PRICE_PCT_BASE[code]
        pct_change = (current - base_price) / base_price * 100
        abs_pct = abs(pct_change)

        # 计算当前所在整数档位（每5%一档）
        current_level = int(abs_pct // threshold)
        last_level = PRICE_PCT_NOTIFIED.get(code, 0)

        # 达到新档位时发出提醒
        if current_level > last_level and current_level > 0:
            direction = "📈 上涨" if pct_change > 0 else "📉 下跌"
            level_label = f"{current_level * threshold:.0f}%"
            change_amount = (current - base_price) * stock["shares"]
            pct_symbol = "+" if pct_change > 0 else ""

            alerts.append({
                "code": code,
                "name": name,
                "current_price": current,
                "base_price": base_price,
                "pct_change": pct_change,
                "level": current_level,
                "direction": direction,
                "change_amount": change_amount,
                "level_label": level_label,
                "pct_symbol": pct_symbol,
            })
            PRICE_PCT_NOTIFIED[code] = current_level

    return alerts

PORTFOLIO = [
    {"code": "002475", "name": "立讯精密", "shares": 5000, "cost": 56.187},
    {"code": "300476", "name": "胜宏科技", "shares": 500, "cost": 291.253},
    {"code": "688195", "name": "腾景科技", "shares": 200, "cost": 185.782},
    {"code": "600487", "name": "亨通光电", "shares": 1000, "cost": 64.686},
    {"code": "000725", "name": "京东方A", "shares": 2000, "cost": 7.846},
    {"code": "002156", "name": "通富微电", "shares": 600, "cost": 79.259},
    {"code": "688521", "name": "芯原股份", "shares": 200, "cost": 130.566},
]

def calculate_dynamic_step(code: str, current_price: float = 0, recent_changes: list = None) -> float:
    """基于股票类型、价格、近期波动动态计算网格步长
    规则：
    - 科创板(688) / 创业板(300)：波动大 → 步长略宽
    - 低价股(<20元)：波动相对小 → 步长略窄
    - 高价股(>100元)：波动相对大 → 步长略宽
    - 近期波动大 → 步长加宽
    返回步长百分比（2.5% ~ 7.5%）
    """
    base_step = 5.0

    # 规则1: 股票类型调整
    if code.startswith(("688", "689")):  # 科创板
        base_step += 0.5
    elif code.startswith(("300", "301")):  # 创业板
        base_step += 0.3
    elif code.startswith("002"):  # 中小板
        base_step += 0.2

    # 规则2: 价格区间调整
    if current_price > 0:
        if current_price < 15:
            base_step -= 0.5  # 低价股波动小
        elif current_price < 30:
            base_step -= 0.2
        elif current_price > 150:
            base_step += 1.0  # 高价股波动大
        elif current_price > 80:
            base_step += 0.5

    # 规则3: 近期波动调整（如果有涨跌幅数据）
    if recent_changes and len(recent_changes) >= 5:
        avg_change = sum(abs(x) for x in recent_changes[-5:]) / 5
        if avg_change > 3.0:
            base_step += 1.0  # 近期波动大，加宽步长
        elif avg_change > 2.0:
            base_step += 0.5

    # 限制在合理范围
    base_step = max(2.5, min(base_step, 7.5))

    return round(base_step, 1)

def calculate_portfolio(prices_map):
    """计算持仓盈亏"""
    total_cost = 0
    total_value = 0
    total_tick_profit = 0
    results = []

    for stock in PORTFOLIO:
        if stock["shares"] <= 0:
            continue
        code = stock["code"]
        sina_code = code_to_sina(code)
        current = prices_map.get(sina_code, 0)

        # 先保存上轮价格，再决定是否更新缓存（避免先写后读导致区间变动恒为0）
        last_price = LAST_PRICE_CACHE.get(code, 0)
        cost = stock["cost"]
        shares = stock["shares"]

        if current <= 0:
            # 停牌/退市股：保留缓存中的有效价格，不覆盖为0
            current = LAST_PRICE_CACHE.get(code, 0)
            if current <= 0:
                # 首次启动且无缓存：使用成本价兜底，保证总市值和总成本不被低估
                current = cost
                tick_profit = 0
                tick_pct = 0
            else:
                # 停牌股：区间变动为0（价格未变），但计入总市值和总成本
                tick_profit = 0
                tick_pct = 0
        else:
            # 正常价格：更新缓存（先算区间变动，再覆盖）
            LAST_PRICE_CACHE[code] = current
            LAST_PRICE_AGE[code] = 0
            tick_profit = (current - last_price) * shares if last_price > 0 else 0
            tick_pct = (current - last_price) / last_price * 100 if last_price > 0 else 0

        value = current * shares
        cost_total = cost * shares
        profit = value - cost_total
        profit_pct = (current - cost) / cost * 100 if cost > 0 else 0

        total_cost += cost_total
        total_value += value
        total_tick_profit += tick_profit

        results.append({
            "code": code,
            "name": stock["name"],
            "shares": shares,
            "cost": cost,
            "current": current,
            "value": value,
            "profit": profit,
            "profit_pct": profit_pct,
            "tick_profit": tick_profit,
            "tick_pct": tick_pct,
        })

    total_profit = total_value - total_cost
    total_profit_pct = (total_profit / total_cost * 100) if total_cost > 0 else 0

    return {
        "stocks": results,
        "total_cost": total_cost,
        "total_value": total_value,
        "total_profit": total_profit,
        "total_profit_pct": total_profit_pct,
        "total_tick_profit": total_tick_profit,
    }

PORTFOLIO_CODES = {s["code"] for s in PORTFOLIO if s["shares"] > 0}

def code_to_sina(code):
    """6位代码 → 新浪格式 (sh600131 / sz000400 / bj430047)"""
    if code.startswith(("sh", "sz", "bj")):
        return code
    if code.startswith(("5", "6", "9")):
        return "sh" + code
    elif code.startswith(("0", "3")):
        return "sz" + code
    elif code.startswith(("4", "8")):
        return "bj" + code
    return "sh" + code

def is_trading_time():
    """判断是否在交易时段内（含集合竞价，跳过午休和节假日）
    强制使用东八区时间，避免系统时区偏差导致误判"""
    cn_tz = pytz.timezone("Asia/Shanghai")
    cn_now = dt.datetime.now(cn_tz)
    now = cn_now.strftime("%H:%M")
    today = cn_now.strftime("%Y-%m-%d")

    if is_holiday():  # 节假日（含周末但排除调休补班）
        return False

    # 交易时段：使用配置常量
    if SESSION_START <= now <= "11:30":
        return True
    # 半日市：下午不交易（需手动配置 _HALF_DAY_DATES，未配置时按正常交易日处理）
    if _HALF_DAY_DATES and today in _HALF_DAY_DATES:
        return False
    if "13:00" <= now <= SESSION_END:
        return True

    return False

_CHINA_HOLIDAYS_2026 = {
    "2026-01-01", "2026-01-02",  # 元旦
    "2026-02-16", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20", "2026-02-21", "2026-02-22",  # 春节
    "2026-04-06",  # 清明节
    "2026-05-01", "2026-05-02", "2026-05-03", "2026-05-04", "2026-05-05",  # 劳动节
    "2026-06-22",  # 端午节
    "2026-09-25",  # 中秋节
    "2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05", "2026-10-06", "2026-10-07",  # 国庆节
}

_CHINA_WORKDAYS_2026 = {
    "2026-02-14",  # 春节前补班（周六）
    "2026-05-09",  # 劳动节后补班（周六）
    "2026-10-10",  # 国庆节后补班（周六）
}

_holiday_warned = False

_holiday_warned_year = 0

def is_holiday():
    """判断今天是否为A股节假日（含周末，但排除调休补班的周末）
    统一使用东八区时间，避免跨时区部署时误判"""
    global _holiday_warned, _holiday_warned_year
    cn_tz = pytz.timezone("Asia/Shanghai")
    today = dt.datetime.now(cn_tz).date()
    today_str = today.strftime("%Y-%m-%d")
    # 调休补班日：虽然是周末但是交易日，不算节假日
    if today_str in _CHINA_WORKDAYS_2026:
        return False
    # 周末
    if today.weekday() >= 5:
        return True
    # 法定节假日
    if today_str in _CHINA_HOLIDAYS_2026:
        return True
    # 超过2026年，节假日列表过期，保守处理：周末仍可靠，但法定节假日无法判断
    if today.year > 2026:
        # 每年年初提醒一次，避免一次性标志导致跨年后静默失效
        if not _holiday_warned or _holiday_warned_year != today.year:
            _holiday_warned = True
            _holiday_warned_year = today.year
            log("⚠️ 节假日列表仅覆盖到2026年，请更新 _CHINA_HOLIDAYS_2026。2027年起周末检查仍生效，但法定节假日可能误判为非假日。")
    # 显式返回 False，避免隐式返回 None 导致调用方 is_holiday() 语义混乱
    return False

def should_notify(event, code, name, current, target):
    """判断是否应该发送通知：交易时段 + 30分钟去重 + 价格穿越检测
    买入事件：分3级提醒（跌破买入价 / 低3% / 低6%），每级各通知一次
    返回: (should_notify, level_int) 或 (False, None)"""
    if not is_trading_time():
        return False, None

    key = f"{code}_{event}"
    now = time.time()

    # 买入事件：价格回到买入价上方，完全重置等级缓存和所有级别去重
    if event == "买入" and current > target:
        PRICE_POS_CACHE.pop(f"{key}_level", None)
        for lv in range(4):
            NOTIFY_CACHE.pop(f"{key}_L{lv}", None)
        return False, None

    # 买入事件：多级提醒（每级独立30分钟去重，互不干扰）
    if event == "买入" and current <= target:
        # 计算偏离等级：0=刚到买入价，1=低3%，2=低6%，3=低9%+
        discount = (target - current) / target * 100 if target > 0 else 0
        # 用 >= 阈值代替整除，避免浮点精度导致跳级（如 2.99% 误判为 level 0）
        if discount >= 9:
            level = 3
        elif discount >= 6:
            level = 2
        elif discount >= 3:
            level = 1
        else:
            level = 0

        # 每级独立去重：用 {code}_buy_L{level} 作为 key，各级互不干扰
        level_key = f"{key}_L{level}"
        pos_key = f"{key}_level"
        last_level = PRICE_POS_CACHE.get(pos_key, -1)

        # 价格反弹回退：如果当前 level 比历史最高低，回退记录
        # 确保"深跌(L3)→反弹回(L1)→再跌到(L2)"能重新触发 L2 通知
        # 清除当前级别及以上所有级别的去重时间戳
        if last_level >= 0 and level < last_level:
            PRICE_POS_CACHE[pos_key] = level  # 回退到当前等级
            # 清除 >= level 所有级别的去重，确保反弹后再跌回能重新通知
            for lv in range(level, last_level + 1):
                NOTIFY_CACHE.pop(f"{key}_L{lv}", None)

        if now - NOTIFY_CACHE.get(level_key, 0) < 1800:
            return False, None

        # 记录当前到达等级（回退时已在上面设置，非回退时更新为最高到达等级）
        if level >= last_level:
            PRICE_POS_CACHE[pos_key] = level
        NOTIFY_CACHE[level_key] = now
        return True, level

    # 止损/止盈/买入：30分钟全局去重（买入多级已在上面独立处理）
    if now - NOTIFY_CACHE.get(key, 0) < 1800:
        return False, None

    # 止损/止盈：二进制穿越检测
    pos_key = f"{key}_pos"
    curr_pos = "above" if current > target else "below"
    last_pos = PRICE_POS_CACHE.get(pos_key)

    PRICE_POS_CACHE[pos_key] = curr_pos

    if last_pos and last_pos == curr_pos:
        return False, None

    NOTIFY_CACHE[key] = now
    return True, None

def check_and_notify(stocks, prices_map):
    """检查每只股票是否触及关键价位"""
    sina_map = {code_to_sina(s["code"]): s for s in stocks}
    alerts = []
    for sina_code, current in prices_map.items():
        s = sina_map.get(sina_code)
        if not s or current <= 0:
            continue
        # 停牌股：跳过买卖点提醒（缓存旧价可能触发假止损）
        code = s["code"]
        if LAST_PRICE_AGE.get(code, 0) < 0:
            continue
        name = s["name"]
        buy, sl, tp = s["buy"], s["sl"], s["tp"]
        signal = s.get("signal", "")

        # 止损信号：跌破止损价（最高优先级，不受信号降级影响）
        prec = price_precision(code)
        if round(current, prec) <= round(sl, prec):
            alerts.append(("止损", code, name, current, sl, signal))

        # 止盈信号：突破止盈价（只有持仓股票才发送止盈提醒）
        if code in PORTFOLIO_CODES and round(current, price_precision(code)) >= round(tp, price_precision(code)):
            alerts.append(("止盈", code, name, current, tp, signal))

        # 买入信号：现价 ≤ 买入价，且信号未被降级为观望类
        if round(current, prec) <= round(buy, prec):
            # 买入信号需通过 v4.0 算法信号过滤
            # S_WAIT（等回调）和 S_WATCH（关注）在价格真正触及买点时仍需提醒
            # 因为 signal 是早盘快照，盘中暴跌可能在快照之后发生
            always_alert = (S_WAIT, S_WATCH)
            downgraded_signals = (S_WATCH_WK, S_WATCH_LL, S_TBEAR, S_VBEAR, S_HIGH, S_NOBUY)
            if signal not in downgraded_signals:
                alerts.append(("买入", code, name, current, buy, signal))

    # 信号优先级：同股同轮只发最高优先级（止损 > 止盈 > 买入）
    priority = {"止损": 0, "止盈": 1, "买入": 2}
    alerts_by_code = {}
    for event, code, name, current, target, signal in alerts:
        if code not in alerts_by_code or priority.get(event, 99) < priority.get(alerts_by_code[code][0], 99):
            alerts_by_code[code] = (event, code, name, current, target, signal)
    alerts = list(alerts_by_code.values())

    # 发通知（去重 + 穿越检测）：统一使用 round 后的价格，避免浮点精度导致判定断裂
    notified = []
    for event, code, name, current, target, signal in alerts:
        current_r = round(current, price_precision(code))
        target_r = round(target, price_precision(code))
        signal_str = f" [{signal}]" if signal else ""
        # 在 should_notify 更新 PRICE_POS_CACHE 之前，读取旧等级用于补发判断
        last_level = PRICE_POS_CACHE.get(f"{code}_买入_level", -1)
        should, level = should_notify(event, code, name, current_r, target_r)
        if not should:
            continue

        # 买入事件多级提醒：补发跳过的中间等级通知
        if event == '买入' and last_level >= 0 and level > last_level + 1:
            for lvl in range(last_level + 1, level):
                lvl_label = ['触及买入价', '低于买入价3%+', '低于买入价6%+', '低于买入价9%+'][min(lvl, 3)]
                mac_notify(
                    title=f'⚠️ 买入提醒 {code} {name}{signal_str}',
                    subtitle=f'现价 {current_r:.2f} ↓ 目标 {target_r:.2f} | {lvl_label}',
                    message=f'{name} 补发：已触及买入价 {target_r:.2f}（{lvl_label}）',
                    event_type='买入',
                )
                log(f'🔔 买入(补发L{lvl}) → {code} {name} 现价={current_r:.2f} 目标={target_r:.2f} | {lvl_label}{signal_str}')
                notified.append(('买入', code, name, current_r, target_r, signal))
                if should_send_email('买入', code, name, current_r, target_r, level=lvl):
                    email_subj = f"买入提醒(补发)：{name}({code})"
                    email_body = f"股票代码：{code}\n股票名称：{name}\n现价：{current_r:.2f}\n买入参考价：{target_r:.2f}\n提醒等级：{lvl_label}\n---\n此邮件由 A股监控脚本自动发送（补发中间跳级）。"
                    send_email_async(email_subj, email_body, '买入')

        # 买入事件多级提醒：逐级发送通知（含跳级补发）
        if event == "买入" and level is not None:
            discount = (target_r - current_r) / target_r * 100 if target_r > 0 else 0
            level_label = ["触及买入价", "低于买入价3%+", "低于买入价6%+", "低于买入价9%+"][min(level, 3)]
            extra = f" | {level_label}"
            mac_notify(
                title=f"⚠️ {event}提醒 {code} {name}{signal_str}",
                subtitle=f"现价 {current_r:.2f} ↓ 目标 {target_r:.2f}{extra}",
                message=f"{name} 现价 {current_r:.2f}，已触及{event}价 {target_r:.2f}（{level_label}）",
                event_type=event,
            )
            log(f"🔔 {event} → {code} {name} 现价={current_r:.2f} 目标={target_r:.2f}{extra}{signal_str}")
            notified.append((event, code, name, current_r, target_r, signal))

            # 发送邮件（异步，不阻塞主循环）
            if should_send_email(event, code, name, current_r, target_r, level=level):
                email_subject = f"{event}提醒：{name}({code})"
                email_body = f"""
股票代码：{code}
股票名称：{name}
触发事件：{event}（{level_label}）
现价：{current_r:.2f}
目标价：{target_r:.2f}
价格偏离：{(current_r - target_r) / target_r * 100:.2f}%

监控时间：{time.strftime("%Y-%m-%d %H:%M:%S")}
                """.strip()
                send_email_async(email_subject, email_body, event)
        else:
            arrow = "↑" if current_r > target_r else "↓"
            discount = (target_r - current_r) / target_r * 100 if target_r > 0 else 0
            if event == "买入" and current_r < target_r:
                extra = f" | 低于买入价{discount:.1f}%"
            else:
                extra = ""
            mac_notify(
                title=f"⚠️ {event}提醒 {code} {name}{signal_str}",
                subtitle=f"现价 {current_r:.2f} {arrow} 目标 {target_r:.2f}{extra}",
                message=f"{name} 现价 {current_r:.2f}，已触及{event}价 {target_r:.2f}{extra}",
                event_type=event,
            )
            log(f"🔔 {event} → {code} {name} 现价={current_r:.2f} 目标={target_r:.2f}{extra}{signal_str}")
            notified.append((event, code, name, current_r, target_r, signal))

            # 发送邮件（异步，不阻塞主循环）
            if should_send_email(event, code, name, current_r, target_r):
                email_subject = f"{event}提醒：{name}({code})"
                email_body = f"""
股票代码：{code}
股票名称：{name}
触发事件：{event}
现价：{current_r:.2f}
目标价：{target_r:.2f}
价格偏离：{(current_r - target_r) / target_r * 100:.2f}%

监控时间：{time.strftime("%Y-%m-%d %H:%M:%S")}
                """.strip()
                send_email_async(email_subject, email_body, event)

    return notified

def run_v40(rows, price, pct):
    if len(rows) < 60:
        return None
    df = pd.DataFrame(rows, columns=K_FIELDS.split(","))
    df[K_NUM_COLS] = df[K_NUM_COLS].apply(pd.to_numeric, errors="coerce")
    if price <= 0 or np.isnan(price):
        return None
    ind = calc_indicators(df)
    if ind["high_250"] is None or ind["high_250"] <= 0:
        return None
    tscore = trend_score(price, ind)
    bs_result = calc_buy_sell(price, ind, tscore)
    if bs_result["buy_point"] is None:
        return None
    vol_signal = vol_price_signal(pct, ind["vol_ratio"])
    signal = judge_signal(bs_result["dist_to_buy"], tscore, ind["vol_ratio"],
                          ind["vol_trend"], vol_signal, ind["turn_5"],
                          bs_result["true_risk_ratio"])
    momentum_ok = True
    buy_type = "趋势"
    is_chasing, _ = detect_chase_high(ind)
    if is_chasing and signal in (S_BUY, S_UNDER):
        signal = S_WAIT
        momentum_ok = False
    if not is_chasing:
        is_rev, rev_info = detect_bottom_reversal(ind)
        if is_rev:
            rev_result = calc_reversal_buy_sell(ind)
            if rev_result["buy_point"] is not None:
                bs_result = rev_result
                signal = S_REVERSAL
                buy_type = "反弹"
    if signal in (S_BUY, S_UNDER) and momentum_ok:
        ok, _ = short_term_momentum_filter(ind)
        if not ok:
            signal = S_WAIT
    if signal not in (S_BUY, S_REVERSAL, S_UNDER):
        return None
    return {
        "signal": signal,
        "buy_price": bs_result["buy_point"],
        "stop_loss": bs_result["stop_loss"],
        "take_profit": bs_result["take_profit1"],
        "buy_type": buy_type,
        "tscore": tscore,
    }