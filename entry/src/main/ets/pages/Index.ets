import stockCore from '../../resources/rawfile/core.js';
import { webview } from '@kit.ArkWeb';
import { http } from '@kit.NetworkKit';

import { picker, fileIo } from '@kit.CoreFileKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { image } from '@kit.ImageKit';
import { textRecognition } from '@kit.CoreVisionKit';
import { util } from '@kit.ArkTS';
import { notificationManager } from '@kit.NotificationKit';
import { formBindingData, formProvider } from '@kit.FormKit';
import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { common, wantAgent } from '@kit.AbilityKit';

interface OcrBox {
  value: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

function ocrBox(value: string, points: Array<textRecognition.PixelPoint>, width: number, height: number): OcrBox {
  const xs = points.map((p: textRecognition.PixelPoint) => p.x);
  const ys = points.map((p: textRecognition.PixelPoint) => p.y);
  const left = Math.min(...xs), right = Math.max(...xs);
  const top = Math.min(...ys), bottom = Math.max(...ys);
  return { value, x: (left + right) / (2 * width), y: (top + bottom) / (2 * height),
    w: (right - left) / width, h: (bottom - top) / height };
}

interface GridRule {
  code: string;
  name: string;
  buyLevel: number | null;
  buyPrice: number | null;
  sellLevel: number | null;
  sellPrice: number | null;
  shares: number;
}

interface TargetRule {
  code: string;
  name: string;
  direction: string;
  price: number;
}

interface SignalRule {
  code: string;
  name: string;
  buy: number;
  sl: number;
  tp: number;
  holding: boolean;
  signal: string;
}

interface BriefRule {
  kind: string;
  day: string;
  time: string;
  text: string;
}

interface MonitorRules {
  day: string;
  tradingDay: boolean;
  grid: GridRule[];
  targets: TargetRule[];
  signals: SignalRule[];
  briefs: BriefRule[];
}

interface WidgetData {
  value: string;
  profit: string;
  profitPct: string;
  dayPnl: string;
  pending: string;
  updated: string;
}

interface QuoteItem {
  price: number;
  prevClose?: number;
  stamp: string;
}

interface ChartBar {day: string; open: number; high: number; low: number; close: number; volume: number;}
interface HkTargetResult {book: string; messages: string[]; rule: GridRule | null;}

interface MinuteReportBatch {
  through: string;
  records: ReportItem[];
}

interface ReportItem {
  at: string;
  text: string;
}

interface RemoteTarget {
  url: string;
  referer: string;
}

const origin = 'https://stock-monitor.invalid/';
const symbolPattern = /^(sh|sz|bj)[0-9]{6}$/;
const BUNDLE_NAME = 'com.dyshi.stockmonitor';

function symbolOf(code: string): string {
  if (/^[569]/.test(code)) {
    return 'sh' + code;
  }
  if (/^[48]/.test(code)) {
    return 'bj' + code;
  }
  return 'sz' + code;
}

function cnNow(): Date {
  return new Date(Date.now() + 8 * 3600000);
}

function cnDayOf(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function cnClockOf(d: Date): string {
  return d.toISOString().slice(11, 19);
}

function isTradingWindow(d: Date): boolean {
  const t = d.toISOString().slice(11, 16);
  return (t >= '09:30' && t <= '11:30') || (t >= '13:00' && t <= '15:00');
}

function remoteTargets(path: string): RemoteTarget[] {
  const parts = path.split('/');
  const kind = parts[1];
  const symbol = parts[2];
  if (!symbol || parts.length !== 3) {
    return [];
  }
  if (kind === 'hkquote' && /^\d{5}$/.test(symbol)) {
    return [{ url: 'https://hq.sinajs.cn/list=rt_hk' + symbol, referer: 'https://finance.sina.com.cn/' }];
  }
  if (/^\d{5}$/.test(symbol)) {
    if (kind === 'hkminutes') {
      return [{ url: 'https://push2his.eastmoney.com/api/qt/stock/trends2/get?secid=116.' + symbol +
        '&ndays=5&fields1=f1,f2,f3,f4,f5,f8&fields2=f51,f52,f53,f54,f55,f56,f57,f58',
        referer: 'https://quote.eastmoney.com/' }];
    }
    if (kind === 'hkhistory') {
      return [{ url: 'https://web.ifzq.gtimg.cn/appstock/app/hkfqkline/get?param=hk' + symbol +
        ',day,,,320,qfq', referer: 'https://gu.qq.com/' }];
    }
  }
  if (kind === 'quote' && symbol.split(',').length <= 20 && symbol.split(',').every((s: string) => symbolPattern.test(s))) {
    return [
      { url: 'https://hq.sinajs.cn/list=' + symbol, referer: 'https://finance.sina.com.cn/' },
      { url: 'https://qt.gtimg.cn/q=' + symbol, referer: 'https://gu.qq.com/' }
    ];
  }
  if (!symbolPattern.test(symbol)) {
    return [];
  }
  if (/^minute(1|5|15|30|60)$/.test(kind)) {
    return [{ url: 'https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?ma=no&scale=' +
      kind.substring(6) + '&symbol=' + symbol + '&datalen=300', referer: 'https://finance.sina.com.cn/' }];
  }
  if (kind === 'bars' || kind === 'history') {
    const count = kind === 'bars' ? '95' : '320';
    return [
      { url: 'https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?scale=240&ma=no&symbol=' +
        symbol + '&datalen=' + count, referer: 'https://finance.sina.com.cn/' },
      { url: 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=' + symbol + ',day,,,' + count + ',qfq',
        referer: 'https://gu.qq.com/' }
    ];
  }
  if (kind === 'shares') {
    return [
      { url: 'https://stock.finance.sina.com.cn/stock/api/jsonp.php/var%20KKE_ShareAmount_' + symbol +
        '=/StockService.getAmountBySymbol?_=20&symbol=' + symbol, referer: 'https://finance.sina.com.cn/' },
      { url: 'https://qt.gtimg.cn/q=' + symbol, referer: 'https://gu.qq.com/' }
    ];
  }
  return [];
}

async function serveMarket(targets: RemoteTarget[], response: WebResourceResponse): Promise<void> {
  response.setResponseIsReady(false);
  let ok = false;
  for (const target of targets) {
    const client = http.createHttp();
    try {
      const result = await client.request(target.url, {
        header: { 'Referer': target.referer, 'User-Agent': 'Mozilla/5.0' },
        expectDataType: http.HttpDataType.ARRAY_BUFFER, connectTimeout: 7000, readTimeout: 15000,
        usingCache: false
      });
      const body = result.result as ArrayBuffer;
      if (result.responseCode === 200 && body && body.byteLength > 0) {
        response.setResponseCode(200);
        response.setResponseData(body);
        ok = true;
        break;
      }
    } catch (e) {
      // 当前行情源失败，尝试下一个
    } finally {
      client.destroy();
    }
  }
  if (!ok) {
    response.setResponseCode(503);
    response.setResponseData('');
  }
  response.setResponseIsReady(true);
}

async function fetchMarketText(url: string, referer: string): Promise<string> {
  const client = http.createHttp();
  try {
    const result = await client.request(url, {
      header: { 'Referer': referer, 'User-Agent': 'Mozilla/5.0' },
      expectDataType: http.HttpDataType.ARRAY_BUFFER, connectTimeout: 7000, readTimeout: 10000,
      usingCache: false
    });
    const body = result.result as ArrayBuffer;
    if (result.responseCode !== 200 || !body || body.byteLength === 0) {
      return '';
    }
    return util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(body));
  } catch (e) {
    return '';
  } finally {
    client.destroy();
  }
}

function parseQuoteText(text: string): Map<string, QuoteItem> {
  const out: Map<string, QuoteItem> = new Map();
  if (!text) {
    return out;
  }
  const sina = /hq_str_(?:sh|sz|bj)(\d{6})="([^"]*)"/g;
  let m = sina.exec(text);
  while (m !== null) {
    const f = m[2].split(',');
    const price = Number(f[3]);
    if (f.length >= 32 && price > 0 && /^\d{4}-\d\d-\d\d$/.test(f[30]) && /^\d\d:\d\d:\d\d$/.test(f[31])) {
      out.set(m[1], { price: price, prevClose: Number(f[2]), stamp: f[30] + ' ' + f[31] });
    }
    m = sina.exec(text);
  }
  if (out.size > 0) {
    return out;
  }
  const tencent = /v_(?:sh|sz|bj)(\d{6})="([^"]*)"/g;
  m = tencent.exec(text);
  while (m !== null) {
    const f = m[2].split('~');
    const price = f.length > 3 ? Number(f[3]) : 0;
    const dt = f.length > 30 ? f[30] : '';
    if (f.length >= 40 && price > 0 && /^\d{14}$/.test(dt)) {
      const stamp = dt.slice(0, 4) + '-' + dt.slice(4, 6) + '-' + dt.slice(6, 8) + ' ' +
        dt.slice(8, 10) + ':' + dt.slice(10, 12) + ':' + dt.slice(12, 14);
      out.set(m[1], { price: price, prevClose: Number(f[4]), stamp: stamp });
    }
    m = tencent.exec(text);
  }
  return out;
}

class MonitorNotices {
  private context: common.UIAbilityContext | null = null;
  private rules: MonitorRules | null = null;
  private timerId: number = -1;
  private checking: boolean = false;
  private hkTargetBook: string = '';
  private hkGrid: GridRule[] = [];
  private hkSignals: SignalRule[] = [];
  private hkDay: string = '';
  private checkingHk: boolean = false;
  private checkingMinutes: boolean = false;
  private minuteCursor: Map<string, string> = new Map();
  private gridSince: Map<string, string> = new Map();
  private notificationId: number = Math.floor(Date.now() / 1000);
  private taskRunning: boolean = false;
  private reports: ReportItem[] = [];
  private flags: Map<string, boolean> = new Map();
  private lastAlert: Map<string, number> = new Map();
  private alertedTargets: Set<string> = new Set();
  private firedBriefs: Set<string> = new Set();

  attach(context: common.UIAbilityContext): void {
    this.context = context;
  }

  async saveReport(day: string, encoded: string): Promise<void> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) { return; }
    const paths = await new picker.DocumentViewPicker().save({ newFileNames: ['今日可买入_' + day + '.xlsx'] });
    if (!paths.length) { return; }
    const data = new util.Base64Helper().decodeSync(encoded);
    const file = fileIo.openSync(paths[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    try {
      fileIo.writeSync(file.fd, data.buffer);
    } finally {
      fileIo.closeSync(file);
    }
  }

  async saveFile(fileName: string, text: string): Promise<string> {
    try {
      const safe = fileName.replace(/[\\/:*?"<>|]/g, '_');
      const paths = await new picker.DocumentViewPicker().save({ newFileNames: [safe] });
      if (!paths.length) { return ''; }
      const file = fileIo.openSync(paths[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
      try {
        fileIo.writeSync(file.fd, text);
      } finally {
        fileIo.closeSync(file);
      }
      return paths[0];
    } catch (e) {
      return '';
    }
  }

  async pickHoldingsImage(): Promise<string> {
    const selection = await new photoAccessHelper.PhotoViewPicker().select({
      MIMEType: photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE, maxSelectNumber: 1
    });
    if (!selection.photoUris.length) { return ''; }
    const file = fileIo.openSync(selection.photoUris[0], fileIo.OpenMode.READ_ONLY);
    try {
      const source = image.createImageSource(file.fd);
      try {
        const info = await source.getImageInfo();
        const scale = Math.min(1, 3600 / Math.max(info.size.width, info.size.height));
        const width = Math.max(1, Math.round(info.size.width * scale));
        const height = Math.max(1, Math.round(info.size.height * scale));
        const pixels = await source.createPixelMap({ desiredSize: { width, height }, desiredPixelFormat: image.PixelMapFormat.RGBA_8888 });
        try {
          const result = await textRecognition.recognizeText({ pixelMap: pixels });
          const boxes: OcrBox[] = [];
          for (const block of result.blocks) {
            for (const line of block.lines) {
              const box = ocrBox(line.value, line.cornerPoints, width, height);
              if (box.w > 0.23 && line.words.length > 1) {
                for (const word of line.words) {
                  boxes.push(ocrBox(word.value, word.cornerPoints, width, height));
                }
              } else {
                boxes.push(box);
              }
            }
          }
          return JSON.stringify(boxes);
        } finally {
          await pixels.release();
        }
      } finally {
        await source.release();
      }
    } finally {
      fileIo.closeSync(file);
    }
  }

  async pickFile(): Promise<string> {
    try {
      const uris = await new picker.DocumentViewPicker().select({ maxSelectNumber: 1 });
      if (!uris || uris.length === 0) { return ''; }
      const file = fileIo.openSync(uris[0], fileIo.OpenMode.READ_ONLY);
      try {
        const stat = fileIo.statSync(file.fd);
        if (stat.size <= 0 || stat.size > 2097152) { return ''; }
        const buf = new ArrayBuffer(stat.size);
        fileIo.readSync(file.fd, buf);
        return util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(buf));
      } finally {
        fileIo.closeSync(file);
      }
    } catch (e) {
      return '';
    }
  }

  enable(): void {
    notificationManager.requestEnableNotification().catch(() => {});
  }

  publish(text: string): void {
    notificationManager.publish({
      id: ++this.notificationId,
      content: { notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal: { title: '股票监控', text: text.substring(0, 450) } }
    }).catch(() => {});
  }

  setRules(json: string): void {
    try {
      const parsed = JSON.parse(json) as MonitorRules;
      if (!parsed || !Array.isArray(parsed.grid) || !Array.isArray(parsed.targets) || !Array.isArray(parsed.signals)) {
        return;
      }
      if (!Array.isArray(parsed.briefs)) {
        parsed.briefs = [];
      }
      const keys: Set<string> = new Set();
      for (const t of parsed.targets) {
        keys.add(this.targetKey(t));
      }
      const kept: Set<string> = new Set();
      this.alertedTargets.forEach((k: string) => {
        if (keys.has(k)) { kept.add(k); }
      });
      this.alertedTargets = kept;
      const now = cnNow();
      for (const g of parsed.grid) {
        const previous = this.rules?.grid.find((r: GridRule) => r.code === g.code);
        if (parsed.day !== this.rules?.day || !previous ||
          previous.buyPrice !== g.buyPrice || previous.sellPrice !== g.sellPrice) {
          this.gridSince.set(g.code, cnDayOf(now) + ' ' + cnClockOf(now));
        }
      }
      this.rules = parsed;
      if (parsed.grid.length + parsed.targets.length + parsed.signals.length + parsed.briefs.length > 0) {
        this.startTimer();
        this.ensureContinuousTask();
      }
    } catch (e) {
      // 忽略无法解析的规则
    }
  }

  setHkBackgroundTargets(book: string): string {
    const previous = this.hkTargetBook;
    this.hkTargetBook = book;
    return previous;
  }

  setHkRules(json: string): void {
    const parsed = JSON.parse(json) as MonitorRules;
    this.hkDay = parsed.day;
    const now = cnNow();
    for (const g of parsed.grid || []) {
      const previous = this.hkGrid.find((old: GridRule) => old.code === g.code);
      if (!previous || previous.buyPrice !== g.buyPrice || previous.sellPrice !== g.sellPrice ||
          !(this.gridSince.get(g.code) || '').startsWith(parsed.day)) {
        this.gridSince.set(g.code, cnDayOf(now)+' '+cnClockOf(now));
      }
    }
    this.hkGrid = parsed.grid || [];
    this.hkSignals = parsed.signals;
    if (this.hkSignals.length) {
      this.startTimer();
      this.ensureContinuousTask();
    }
  }

  private async checkHk(): Promise<void> {
    const now = cnNow(), day = cnDayOf(now), time = cnClockOf(now);
    if (this.checkingHk || (this.hkDay !== day && !this.hkTargetBook) || !this.hkSignals.length ||
      !((time >= '09:30:00' && time <= '12:00:59') || (time >= '13:00:00' && time <= '16:10:59'))) return;
    this.checkingHk = true;
    const until = day + ' ' + time;
    try {
      for (let i = 0; i < this.hkSignals.length; i += 3) {
        await Promise.all(this.hkSignals.slice(i, i + 3).map(async (rule: SignalRule) => {
          try {
            const target = remoteTargets('api/hkquote/' + rule.code)[0];
            const raw = await fetchMarketText(target.url, target.referer);
            const quote: QuoteItem | null = stockCore.parseHkQuote(raw, rule.code);
            const current = this.hkSignals.find((s: SignalRule) => s.code === rule.code);
            if (!current || (this.hkDay !== day && !this.hkTargetBook) || !quote || !stockCore.liveHkQuote(quote, Date.now())) return;
            if (this.hkTargetBook) {
              const next: HkTargetResult = stockCore.stepHkTargets(this.hkTargetBook, rule.code, quote, day);
              this.hkTargetBook = next.book;
              const newRule = next.rule;
              if (newRule) {
                const previous = this.hkGrid.find((g: GridRule) => g.code === rule.code);
                if (!previous || previous.buyPrice !== newRule.buyPrice || previous.sellPrice !== newRule.sellPrice) {
                  this.gridSince.set(rule.code, until);
                  this.hkGrid = this.hkGrid.filter((g: GridRule) => g.code !== rule.code);
                  this.hkGrid.push(newRule);
                }
              }
              for (const message of next.messages) this.alert(message, until);
            }
            const grid = this.hkGrid.filter((g: GridRule) => g.code === rule.code);
            const rules: MonitorRules = { day, tradingDay: true, grid: [], targets: [], signals: [current], briefs: [] };
            const quotes = new Map<string, QuoteItem>();
            quotes.set(rule.code, quote);
            if (this.hkDay === day) this.evaluate(rules, quotes, now);
            if (!current.holding) return;
            const feed = remoteTargets('api/hkminutes/' + rule.code)[0];
            const body = await fetchMarketText(feed.url, feed.referer);
            if (!body || !this.hkSignals.some((s: SignalRule) => s.code === rule.code && s.holding)) return;
            const bars: ChartBar[] = stockCore.hkChartBars(JSON.parse(body), rule.code, 1, until);
            const cursor = this.minuteCursor.get(rule.code) || '';
            const after = cursor.startsWith(day) ? cursor : day + ' ' + cnClockOf(new Date(now.getTime() - 120000));
            const observed: GridRule = {code: rule.code, name: rule.name, buyLevel: null, buyPrice: null,
              sellLevel: null, sellPrice: null, shares: 0};
            const batch: MinuteReportBatch = stockCore.gridMinuteReports(bars, grid[0] || observed, until, after, this.gridSince.get(rule.code) || until);
            if (batch.through <= after) return;
            this.minuteCursor.set(rule.code, batch.through);
            for (const record of batch.records) this.alert(record.text, record.at);
          } catch (e) {
            // 单一行情源暂缺时继续监控其余持仓。
          }
        }));
      }
    } finally {
      this.checkingHk = false;
    }
  }

  monitorStatus(): string {
    return JSON.stringify({ day: this.rules?.day || '', tradingDay: this.rules?.tradingDay || false,
      hkDay: this.hkDay, hkCodes: this.hkSignals.filter((r: SignalRule) => r.holding).map((r: SignalRule) => r.code),
      running: this.taskRunning, codes: this.rules?.signals.filter((r: SignalRule) => r.holding).map((r: SignalRule) => r.code) || [] });
  }

  setWidgetData(json: string): void {
    if (!this.context || !json) {
      return;
    }
    try {
      const parsed = JSON.parse(json) as WidgetData;
      if (!parsed || typeof parsed.value !== 'string') {
        return;
      }
      const dir = this.context.filesDir;
      const file = fileIo.openSync(dir + '/widget-data.json',
        fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
      try {
        fileIo.writeSync(file.fd, json);
      } finally {
        fileIo.closeSync(file);
      }
      let ids: string[] = [];
      try {
        ids = JSON.parse(fileIo.readTextSync(dir + '/widget-forms.json')) as string[];
      } catch (e) {
        ids = [];
      }
      for (const id of ids) {
        formProvider.updateForm(id, formBindingData.createFormBindingData(parsed)).catch(() => {});
      }
    } catch (e) {
      // 卡片数据写入失败时忽略
    }
  }

  drainReports(): string {
    const out = JSON.stringify(this.reports);
    this.reports = [];
    return out;
  }

  private targetKey(t: TargetRule): string {
    return 't-' + t.code + '-' + t.direction + '-' + t.price;
  }

  private startTimer(): void {
    if (this.timerId >= 0) {
      return;
    }
    this.timerId = setInterval(() => { this.check(); }, 60000);
    this.check();
  }

  private async ensureContinuousTask(): Promise<void> {
    if (this.taskRunning || !this.context) {
      return;
    }
    try {
      const info: wantAgent.WantAgentInfo = {
        wants: [{ bundleName: BUNDLE_NAME, abilityName: 'EntryAbility' }],
        operationType: wantAgent.OperationType.START_ABILITY,
        requestCode: 0,
        wantAgentFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
      };
      const agent = await wantAgent.getWantAgent(info);
      await backgroundTaskManager.startBackgroundRunning(this.context,
        backgroundTaskManager.BackgroundMode.DATA_TRANSFER, agent);
      this.taskRunning = true;
    } catch (e) {
      this.taskRunning = false;
    }
  }

  private async check(): Promise<void> {
    this.checkHk();
    if (this.checking) {
      return;
    }
    const rules = this.rules;
    if (!rules) {
      return;
    }
    const now = cnNow();
    const day = cnDayOf(now);
    if (rules.day !== day || !rules.tradingDay) {
      return;
    }
    const weekday = now.getUTCDay();
    if (weekday === 0 || weekday === 6) {
      return;
    }
    this.checkBriefs(rules, now, day);
    if (!isTradingWindow(now)) {
      return;
    }
    const symbols: string[] = [];
    for (const g of rules.grid) {
      symbols.push(symbolOf(g.code));
    }
    for (const t of rules.targets) {
      symbols.push(symbolOf(t.code));
    }
    for (const s of rules.signals) {
      symbols.push(symbolOf(s.code));
    }
    const unique: string[] = Array.from(new Set(symbols));
    if (unique.length === 0) {
      return;
    }
    this.checkMinutes(rules, now);
    this.checking = true;
    try {
      const quotes = await this.fetchQuotes(unique);
      if (quotes.size > 0 && this.rules?.day === day && this.rules.tradingDay) {
        this.evaluate(this.rules, quotes, now);
      }
    } finally {
      this.checking = false;
    }
  }

  private async checkMinutes(rules: MonitorRules, now: Date): Promise<void> {
    if (this.checkingMinutes || !rules.grid.length) return;
    this.checkingMinutes = true;
    const until = rules.day + ' ' + cnClockOf(now);
    // 启动时只提示最近两分钟，此后以各股实际收到的最后一根为游标。
    const initial = new Date(now.getTime() - 120000);
    const floor = rules.day + ' ' + cnClockOf(initial);
    try {
      for (let i = 0; i < rules.grid.length; i += 3) {
        await Promise.all(rules.grid.slice(i, i + 3).map(async (rule: GridRule) => {
          try {
            const target = remoteTargets('api/minute1/' + symbolOf(rule.code))[0];
            const body = await fetchMarketText(target.url, target.referer);
            const current = this.rules?.grid.find((g: GridRule) => g.code === rule.code);
            if (!body || !current || this.rules?.day !== rules.day || !this.rules.tradingDay) return;
            const cursor = this.minuteCursor.get(rule.code) || '';
            const after = cursor.startsWith(rules.day) ? cursor : floor;
            const batch: MinuteReportBatch = stockCore.gridMinuteReports(JSON.parse(body), current,
              until, after, this.gridSince.get(rule.code) || until);
            if (batch.through <= after) return;
            this.minuteCursor.set(rule.code, batch.through);
            for (const record of batch.records) this.alert(record.text, record.at);
          } catch (e) {
            // 单股分钟源失败时保留游标，下一轮补查。
          }
        }));
      }
    } finally {
      this.checkingMinutes = false;
    }
  }

  private checkBriefs(rules: MonitorRules, now: Date, day: string): void {
    const clock = cnClockOf(now);
    for (const b of rules.briefs) {
      if (!b || b.day !== day || !/^\d{2}:\d{2}$/.test(b.time)) {
        continue;
      }
      const key = b.kind + '-' + day;
      if (this.firedBriefs.has(key)) {
        continue;
      }
      const due = b.time + ':00';
      const minutes = Math.min(24 * 60 - 1, Number(b.time.slice(0, 2)) * 60 + Number(b.time.slice(3, 5)) + 20);
      const end = String(Math.floor(minutes / 60)).padStart(2, '0') + ':' +
        String(minutes % 60).padStart(2, '0') + ':59';
      if (clock >= due && clock <= end) {
        this.firedBriefs.add(key);
        this.alert(b.text || '定时简报', day + ' ' + clock);
      }
    }
  }

  private async fetchQuotes(symbols: string[]): Promise<Map<string, QuoteItem>> {
    const out: Map<string, QuoteItem> = new Map();
    for (let i = 0; i < symbols.length; i += 20) {
      const batch = symbols.slice(i, i + 20).join(',');
      let text = await fetchMarketText('https://hq.sinajs.cn/list=' + batch, 'https://finance.sina.com.cn/');
      let parsed = parseQuoteText(text);
      if (parsed.size === 0) {
        text = await fetchMarketText('https://qt.gtimg.cn/q=' + batch, 'https://gu.qq.com/');
        parsed = parseQuoteText(text);
      }
      parsed.forEach((q: QuoteItem, code: string) => {
        const age = Date.now() - Date.parse(q.stamp.replace(' ', 'T') + '+08:00');
        if (age >= -90000 && age <= 300000 && q.stamp.substring(0,10) === cnDayOf(cnNow())) out.set(code, q);
      });
    }
    return out;
  }

  private evaluate(rules: MonitorRules, quotes: Map<string, QuoteItem>, now: Date): void {
    const at = cnDayOf(now) + ' ' + cnClockOf(now);
    for (const g of rules.grid) {
      const q = quotes.get(g.code);
      if (!q) {
        continue;
      }
      const unit = /^\d{5}$/.test(g.code) ? ' 港元' : ' 元';
      if (g.buyPrice !== null && g.buyLevel !== null) {
        const hit = q.price <= g.buyPrice;
        this.edge('grid-buy-' + g.code + '-' + g.buyLevel, hit,
          g.name + ' ' + g.code + ' · 网格买入：现价 ' + q.price.toFixed(2) + unit + '，第 ' + g.buyLevel +
          ' 格目标 ' + g.buyPrice.toFixed(2) + unit + '，每格 ' + g.shares + ' 股', at);
      }
      if (g.sellPrice !== null && g.sellLevel !== null) {
        const hit = q.price >= g.sellPrice;
        this.edge('grid-sell-' + g.code + '-' + g.sellLevel, hit,
          g.name + ' ' + g.code + ' · 网格卖出：现价 ' + q.price.toFixed(2) + unit + '，第 ' + g.sellLevel +
          ' 格目标 ' + g.sellPrice.toFixed(2) + unit + '，每格 ' + g.shares + ' 股', at);
      }
    }
    for (const t of rules.targets) {
      const key = this.targetKey(t);
      if (this.alertedTargets.has(key)) {
        continue;
      }
      const q = quotes.get(t.code);
      if (!q) {
        continue;
      }
      const hit = t.direction === 'up' ? q.price >= t.price : q.price <= t.price;
      if (hit) {
        this.alertedTargets.add(key);
        this.alert(t.name + ' ' + t.code + ' · 自定义到价：现价 ' + q.price + ' 元，' +
          (t.direction === 'up' ? '上涨目标 ' : '下跌目标 ') + t.price + ' 元', at);
      }
    }
    for (const s of rules.signals) {
      const q = quotes.get(s.code);
      if (!q) {
        continue;
      }
      const unit = /^\d{5}$/.test(s.code) ? ' 港元' : ' 元';
      const digits = unit === ' 港元' ? 3 : 2;
      const tag = s.holding ? '持仓' : '自选';
      const sig = s.signal ? ' ' + s.signal : '';
      if (s.buy > 0) {
        this.edge('sig-buy-' + s.code, q.price <= s.buy,
          s.name + ' ' + s.code + ' · 买入提醒[' + tag + ']' + sig + '：现价 ' + q.price.toFixed(digits) +
          unit + '，买入价 ' + s.buy.toFixed(digits) + unit, at);
      }
      if (s.holding && s.sl > 0) {
        this.edge('sig-sl-' + s.code, q.price <= s.sl,
          s.name + ' ' + s.code + ' · 止损提醒：现价 ' + q.price.toFixed(digits) + unit + '，止损价 ' +
          s.sl.toFixed(digits) + unit, at);
      }
      if (s.holding && s.tp > 0) {
        this.edge('sig-tp-' + s.code, q.price >= s.tp,
          s.name + ' ' + s.code + ' · 止盈提醒：现价 ' + q.price.toFixed(digits) + unit + '，止盈价 ' +
          s.tp.toFixed(digits) + unit, at);
      }
    }
  }

  private edge(key: string, active: boolean, text: string, at: string): void {
    const was = this.flags.get(key) === true;
    this.flags.set(key, active);
    if (!active || was) {
      return;
    }
    const last = this.lastAlert.get(key);
    if (last !== undefined && Date.now() - last < 30 * 60 * 1000) {
      return;
    }
    this.lastAlert.set(key, Date.now());
    this.alert(text, at);
  }

  private alert(text: string, at: string): void {
    this.reports.push({ at: at, text: text });
    if (this.reports.length > 50) {
      this.reports.shift();
    }
    notificationManager.publish({
      id: ++this.notificationId,
      content: { notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal: { title: '股票监控 · 后台', text: text.substring(0, 450) } }
    }).catch(() => {});
  }
}

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();

  private notices: MonitorNotices = new MonitorNotices();

  aboutToAppear(): void {
    this.notices.attach(getContext(this) as common.UIAbilityContext);
  }

  build() {
    Column() {
    Web({ src: origin + 'index.html', controller: this.controller })
      .javaScriptAccess(true)
      .mediaPlayGestureAccess(false)
      .domStorageAccess(true)
      .javaScriptProxy({ object: this.notices, name: 'notices',
        methodList: ['enable', 'publish', 'saveReport', 'saveFile', 'pickFile', 'setRules', 'setHkRules', 'setHkBackgroundTargets', 'drainReports', 'monitorStatus', 'setWidgetData'],
        asyncMethodList: ['pickHoldingsImage'], controller: this.controller })
      .onInterceptRequest((event) => {
        const result = new WebResourceResponse();
        const url = event.request.getRequestUrl();
        result.setResponseCode(404);
        result.setReasonMessage('Not Found');
        result.setResponseData('');
        if (!url.startsWith(origin)) {
          return result;
        }
        const path = url.substring(origin.length);
        const upstream = remoteTargets(path);
        if (upstream.length > 0) {
          result.setResponseMimeType('application/octet-stream');
          result.setReasonMessage('Market data');
          serveMarket(upstream, result);
          return result;
        }
        if (!/^(runtime\/)?[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(path)) {
          return result;
        }
        let mime = 'application/octet-stream';
        if (path.endsWith('.html')) { mime = 'text/html'; }
        if (path.endsWith('.js')) { mime = 'application/javascript'; }
        if (path.endsWith('.json')) { mime = 'application/json'; }
        if (path.endsWith('.wav')) { mime = 'audio/wav'; }
        if (path.endsWith('.wasm')) { mime = 'application/wasm'; }
        if (path.endsWith('.css')) { mime = 'text/css'; }
        result.setResponseMimeType(mime);
        if (mime.startsWith('text/') || mime === 'application/javascript' || mime === 'application/json') {
          result.setResponseEncoding('UTF-8');
        }
        result.setResponseCode(200);
        result.setReasonMessage('OK');
        result.setResponseData($rawfile(path));
        return result;
      })
      .width('100%').height('100%')
    }
  }
}
