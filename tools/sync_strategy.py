"""Copy portfolio and executable strategy functions from the adjacent desktop scripts."""
import ast
import csv
import json
import sys
from pathlib import Path

import openpyxl

project = Path(__file__).resolve().parents[1]
desktop = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path.cwd()
assets = project / 'entry/src/main/resources/rawfile'


def extract(filename, functions, constants):
    source = (desktop / filename).read_text()
    pieces = []
    for node in ast.parse(source).body:
        if isinstance(node, ast.FunctionDef) and node.name in functions:
            pieces.append(ast.get_source_segment(source, node))
        if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
            if node.targets[0].id in constants:
                pieces.append(ast.get_source_segment(source, node))
    return '\n\n'.join(pieces)


analysis_functions = 'to_bs_code _is_intraday_session calc_indicators trend_score calc_buy_sell vol_price_signal judge_signal short_term_momentum_filter detect_bottom_reversal detect_chase_high calc_reversal_buy_sell'.split()
constants = 'S_BUY S_REVERSAL S_UNDER S_WAIT S_WATCH S_WATCH_WK S_WATCH_LL S_HIGH S_TBEAR S_VBEAR S_NOBUY K_FIELDS K_NUM_COLS ATR_STOP ATR_TARGET BUY_OFFSET_STRONG BUY_OFFSET_NORMAL VOL_SURGE VOL_ACTIVE VOL_SHRINK VOL_BUILDING TURN_LOW PCT_UP_THRESH PCT_DOWN_THRESH MOMENTUM_MAX_PENALTY'.split()
monitor_functions = 'price_precision analyze_single_stock_v3 code_to_sina get_grid_price grid_at_price next_grid_targets check_grid_trigger calculate_dynamic_step calculate_portfolio check_portfolio_pct_change is_holiday is_trading_time should_notify check_and_notify'.split()
monitor_constants = 'PORTFOLIO PORTFOLIO_CODES PRICE_PCT_BASE PRICE_PCT_NOTIFIED PRICE_POS_CACHE NOTIFY_CACHE LAST_PRICE_CACHE LAST_PRICE_AGE _CHINA_HOLIDAYS_2026 _CHINA_WORKDAYS_2026 _HALF_DAY_DATES SESSION_START SESSION_END _holiday_warned _holiday_warned_year'.split()
parts = ['import datetime as dt\nimport math, time, json\nimport pandas as pd\nimport numpy as np\nimport pytz',
         extract('_analyze_108.py', analysis_functions, constants),
         '\n'.join('_' + name + ' = ' + name for name in analysis_functions if not name.startswith('_')),
         extract('stock_monitor.py', monitor_functions, monitor_constants),
         extract('backtest_fullA.py', ['run_v40'], [])]
(assets / 'strategy.py').write_text('\n\n'.join(parts))
portfolio = ast.literal_eval(next(n.value for n in ast.parse((desktop/'stock_monitor.py').read_text()).body
                                  if isinstance(n, ast.Assign) and ast.unparse(n.targets[0]) == 'PORTFOLIO'))
codes = {p['code'] for p in portfolio if p['shares'] > 0}
book = openpyxl.load_workbook(desktop/'网格交易配置_21只持仓.xlsx', read_only=True, data_only=True)
rows = book['完整网格价格表'].values
header = next(rows)
grid = {}
for cells in rows:
    row = dict(zip(header, cells))
    code = str(row['代码']).zfill(6)
    if code not in codes or code in grid:
        continue
    base, step, shares = float(row['基准价']), float(row['步长%']), int(row['每格股数'])
    if base <= 0 or step < 0 or shares <= 0:
        continue
    grid[code] = dict(base_price=base, step_pct=step or max(5, round(100/base, 2)),
                      step_dynamic=step == 0, shares_per_grid=shares,
                      max_buy_grid=int(row.get('最大买入格') or 3), max_sell_grid=int(row.get('最大卖出格') or 3))
saved = json.loads((desktop/'grid_status.json').read_text())
config_path = assets / 'config.json'
config = json.loads(config_path.read_text()) if config_path.exists() else {}
config.update(portfolio=portfolio, grid=grid, state={c:s for c,s in saved.items() if c in grid})
config_path.write_text(json.dumps(config, ensure_ascii=False))
names = {r['code']:r['name'] for r in csv.DictReader((desktop/'stock_pool_allA_名称.csv').open())}
(assets/'pool.json').write_text(json.dumps([[c,names.get(c,c)] for c in (desktop/'stock_pool_allA.txt').read_text().split()], ensure_ascii=False))
