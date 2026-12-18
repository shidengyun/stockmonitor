"""mobile.py 行为测试：直接以系统 python3 加载 strategy.py + mobile.py。"""
import datetime as dt
import json
import unittest
from pathlib import Path

import pytz

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / 'entry/src/main/resources/rawfile'
CN = pytz.timezone('Asia/Shanghai')

CFG = {
    'portfolio': [
        {'code': '600487', 'name': '亨通光电', 'shares': 1000, 'cost': 64.642},
        {'code': '002475', 'name': '立讯精密', 'shares': 4900, 'cost': 55.69},
    ],
    'grid': {
        '600487': {'base_price': 38.58, 'step_pct': 3.706584, 'step_dynamic': False,
                   'shares_per_grid': 100, 'max_buy_grid': 2, 'max_sell_grid': 3},
        '002475': {'base_price': 47.26, 'step_pct': 2.454507, 'step_dynamic': False,
                   'shares_per_grid': 200, 'max_buy_grid': 2, 'max_sell_grid': 3},
    },
    'state': {},
}
STATE0 = {
    '600487': {'current_grid': 0, 'total_profit': 0, 'trades': [], 'base_price': 38.58, 'step_pct': 3.706584},
    '002475': {'current_grid': 0, 'total_profit': 0, 'trades': [], 'base_price': 47.26, 'step_pct': 2.454507},
}


def stamp(now, price, prev_close, minutes_ago=1):
    return {'price': price, 'previousClose': prev_close,
            'stamp': (now - dt.timedelta(minutes=minutes_ago)).strftime('%Y-%m-%d %H:%M:%S')}


class MobileTest(unittest.TestCase):
    def setUp(self):
        self.ns = {}
        exec(compile((RAW / 'strategy.py').read_text(), 'strategy.py', 'exec'), self.ns)
        exec(compile((RAW / 'mobile.py').read_text(), 'mobile.py', 'exec'), self.ns)
        self.cfg = json.loads(json.dumps(CFG))
        self.ns['initialize'](json.dumps(self.cfg, ensure_ascii=False), json.dumps(STATE0))
        self.ns['is_trading_time'] = lambda: True
        self.now = dt.datetime(2026, 12, 17, 10, 0, 0, tzinfo=CN)

    def tick(self, quotes, now=None):
        return json.loads(self.ns['tick'](json.dumps(quotes), now or self.now))

    def test_initialize_replaces_portfolio_and_holiday_config(self):
        cfg = dict(self.cfg, halfDays=['2026-02-16'],
                   portfolio=[{'code': '600487', 'name': '亨通光电', 'shares': 500, 'cost': 60.0}])
        self.ns['initialize'](json.dumps(cfg, ensure_ascii=False),
                              json.dumps({'999999': {'current_grid': 0}}))
        self.assertEqual(self.ns['PORTFOLIO'][0]['shares'], 500)
        self.assertEqual(self.ns['PORTFOLIO_CODES'], {'600487'})
        self.assertEqual(self.ns['_HALF_DAY_DATES'], {'2026-02-16'})
        self.assertNotIn('999999', self.ns['GRID_STATUS'])

    def test_import_valuation_uses_updated_shares_and_cached_quotes(self):
        self.cfg['portfolio'][0].update(shares=120, cost=23.456)
        self.cfg['portfolio'][1].update(shares=0)
        self.ns['initialize'](json.dumps(self.cfg), '')
        quotes = {'600487': {'price': 58}}
        result = json.loads(self.ns['portfolio_valuation'](json.dumps(quotes)))
        self.assertEqual([r['code'] for r in result['stocks']], ['600487'])
        self.assertEqual(result['total_value'], 6960)
        self.assertAlmostEqual(result['total_cost'], 2814.72)
        self.assertAlmostEqual(result['total_profit'], 4145.28)

    def test_initialize_resets_state_when_grid_param_changed(self):
        state = json.loads(json.dumps(STATE0))
        state['600487'].update(current_grid=1, base_price=30.0)
        self.ns['initialize'](json.dumps(self.cfg, ensure_ascii=False), json.dumps(state))
        self.assertIsNone(self.ns['GRID_STATUS']['600487']['current_grid'])
        self.assertEqual(self.ns['GRID_STATUS']['002475']['current_grid'], 0)

    def test_tick_grid_event_structured_and_watchlist_row(self):
        self.ns['set_watchlist'](json.dumps([{'code': '000725', 'name': '京东方A'}]))
        res = self.tick({'600487': stamp(self.now, 37.0, 38.0),
                         '002475': stamp(self.now, 47.26, 47.0),
                         '000725': stamp(self.now, 4.4, 4.35)})
        self.assertEqual(len(res['gridEvents']), 1)
        ev = res['gridEvents'][0]
        self.assertEqual(ev['code'], '600487')
        self.assertEqual(ev['action'], 'BUY')
        self.assertEqual(ev['grid'], -1)
        self.assertEqual(ev['shares'], 100)
        self.assertEqual(ev['price'], 37.0)
        self.assertAlmostEqual(ev['target'], 37.15, places=2)
        self.assertIn('网格买入', ev['text'])
        self.assertEqual(res['state']['600487']['current_grid'], -1)
        self.assertTrue(any('网格买入' in a for a in res['alerts']))
        row = res['portfolio']['stocks'][0]
        gi = row['gridInfo']
        self.assertEqual(gi['current'], -1)
        self.assertEqual(gi['buy']['level'], -2)
        self.assertAlmostEqual(gi['buy']['price'], 35.72, places=2)
        self.assertEqual(gi['sell']['level'], 0)
        self.assertAlmostEqual(gi['sell']['price'], 38.58, places=2)
        self.assertEqual(res['watch'], [
            {'code': '000725', 'name': '京东方A', 'price': 4.4, 'pct': 1.15, 'signal': None, 'quote': True}])

    def test_watchlist_gets_buy_alert_but_not_stop_loss(self):
        self.ns['signals']['000725'] = {'code': '000725', 'name': '京东方A',
                                        'buy': 4.5, 'sl': 4.0, 'tp': 5.0, 'signal': '可买入'}
        self.ns['signals']['002475'] = {'code': '002475', 'name': '立讯精密',
                                        'buy': 50.0, 'sl': 45.0, 'tp': 60.0, 'signal': '可买入'}
        res = self.tick({'600487': stamp(self.now, 38.0, 38.0),
                         '002475': stamp(self.now, 44.0, 46.0),
                         '000725': stamp(self.now, 3.9, 4.0)})
        alerts = res['alerts']
        self.assertTrue(any('京东方A' in a and '买入' in a for a in alerts), alerts)
        self.assertFalse(any('京东方A' in a and '止损' in a for a in alerts), alerts)
        self.assertTrue(any('立讯精密' in a and '止损' in a for a in alerts), alerts)

    def test_exit_popup_boundaries_freshness_and_reentry(self):
        self.ns['signals']['002475'] = dict(code='002475', name='立讯精密', buy=30, sl=45, tp=60, signal='观望')
        def exits(price, age=1):
            result = self.tick({'002475': stamp(self.now, price, 50, age)})
            return [x for x in result['priceAlerts'] if '止盈提醒' in x or '止损提醒' in x]
        self.assertFalse(exits(60, 10))
        self.assertIn('止盈价 60.00', exits(60)[0])
        self.assertFalse(exits(61))
        self.assertIn('止损价 45.00', exits(45)[0])
        self.assertFalse(exits(44))
        self.assertFalse(exits(50))
        self.ns['NOTIFY_CACHE'].clear()  # 模拟冷却已结束
        self.assertIn('止损价 45.00', exits(44)[0])
        self.ns['is_trading_time'] = lambda: False
        self.assertFalse(exits(61))

    def test_pct_alert_persisted_base_and_day_reset(self):
        self.ns['set_pct_state'](json.dumps({'day': '2026-12-17', 'base': {'600487': 40.0}, 'notified': {'600487': 0}}))
        quotes = {'600487': stamp(self.now, 42.5, 40.0), '002475': stamp(self.now, 47.0, 47.0)}
        res = self.tick(quotes)
        self.assertTrue(any('亨通光电' in a and '上涨' in a and '5%' in a for a in res['alerts']), res['alerts'])
        self.assertEqual(res['pctState']['day'], '2026-12-17')
        self.assertEqual(res['pctState']['base']['600487'], 40.0)
        self.assertEqual(res['pctState']['notified']['600487'], 1)
        again = self.tick(quotes)
        self.assertFalse(any('亨通光电' in a and '上涨' in a for a in again['alerts']), again['alerts'])

        nxt = dt.datetime(2026, 12, 18, 10, 0, 0, tzinfo=CN)
        res2 = self.tick({'600487': stamp(nxt, 44.6, 42.5), '002475': stamp(nxt, 47.0, 47.0)}, nxt)
        self.assertEqual(res2['pctState']['day'], '2026-12-18')
        self.assertEqual(res2['pctState']['base']['600487'], 42.5)
        self.assertFalse(any('亨通光电' in a and '上涨' in a for a in res2['alerts']), res2['alerts'])

    def test_holiday_calendar_and_missing_year_warning(self):
        ih = self.ns['is_holiday']
        self.assertTrue(ih(dt.date(2026, 10, 1)))
        self.assertFalse(ih(dt.date(2026, 2, 14)))   # 调休补班周六
        self.assertTrue(ih(dt.date(2026, 12, 19)))   # 普通周六
        self.assertFalse(ih(dt.date(2026, 12, 18)))
        self.assertFalse(ih(dt.date(2027, 1, 4)))
        res = self.tick({'600487': stamp(self.now, 38.0, 38.0), '002475': stamp(self.now, 47.0, 47.0)})
        self.assertEqual(res['warnings'], [])
        d2027 = dt.datetime(2027, 1, 4, 10, 0, 0, tzinfo=CN)
        res27 = self.tick({'600487': stamp(d2027, 38.0, 38.0), '002475': stamp(d2027, 47.0, 47.0)}, d2027)
        self.assertTrue(any('2027' in w for w in res27['warnings']), res27['warnings'])

    def test_calendar_config_overrides_holiday_table(self):
        cfg = dict(self.cfg, calendar={
            'holidays': ['2027-01-01', '2027-02-08'],
            'workdays': ['2027-02-06'],
        })
        self.ns['initialize'](json.dumps(cfg, ensure_ascii=False), json.dumps(STATE0))
        ih = self.ns['is_holiday']
        self.assertTrue(ih(dt.date(2027, 1, 1)))
        self.assertTrue(ih(dt.date(2027, 2, 8)))
        self.assertFalse(ih(dt.date(2027, 2, 6)))  # 调休补班周六
        self.assertFalse(ih(dt.date(2027, 1, 4)))
        self.assertTrue(ih(dt.date(2026, 10, 1)))  # 内置表仍然生效
        res = self.tick({'600487': stamp(self.now, 38.0, 38.0), '002475': stamp(self.now, 47.0, 47.0)})
        d2027 = dt.datetime(2027, 1, 4, 10, 0, 0, tzinfo=CN)
        res27 = self.tick({'600487': stamp(d2027, 38.0, 38.0), '002475': stamp(d2027, 47.0, 47.0)}, d2027)
        self.assertEqual(res['warnings'], [], '已配置 2027 日历后不应再提示缺失')
        self.assertEqual(res27['warnings'], [])

    def test_calendar_without_new_year_keeps_warning(self):
        cfg = dict(self.cfg, calendar={'holidays': ['2027-01-01'], 'workdays': []})
        self.ns['initialize'](json.dumps(cfg, ensure_ascii=False), json.dumps(STATE0))
        d2028 = dt.datetime(2028, 1, 4, 10, 0, 0, tzinfo=CN)
        res = self.tick({'600487': stamp(d2028, 38.0, 38.0), '002475': stamp(d2028, 47.0, 47.0)}, d2028)
        self.assertTrue(any('2028' in w for w in res['warnings']), res['warnings'])

    def test_watchlist_persists_across_initialize(self):
        self.ns['set_watchlist'](json.dumps([{'code': '000725', 'name': '京东方A'}, {'code': 'bad'}]))
        self.ns['initialize'](json.dumps(self.cfg, ensure_ascii=False), json.dumps(STATE0))
        res = self.tick({'600487': stamp(self.now, 38.0, 38.0), '002475': stamp(self.now, 47.0, 47.0),
                         '000725': stamp(self.now, 4.4, 4.35)})
        self.assertEqual([w['code'] for w in res['watch']], ['000725'])


if __name__ == '__main__':
    unittest.main()
