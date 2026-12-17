import { formBindingData, FormExtensionAbility, formInfo, formProvider } from '@kit.FormKit';
import { Want } from '@kit.AbilityKit';
import { fileIo } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

interface WidgetData {
  value: string;
  profit: string;
  profitPct: string;
  dayPnl: string;
  pending: string;
  updated: string;
}

const EMPTY: WidgetData = { value: '—', profit: '—', profitPct: '', dayPnl: '—', pending: '0', updated: '打开应用后更新' };

function readFormIds(dir: string): string[] {
  try {
    const parsed = JSON.parse(fileIo.readTextSync(dir + '/widget-forms.json')) as string[];
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function writeFormIds(dir: string, ids: string[]): void {
  try {
    const file = fileIo.openSync(dir + '/widget-forms.json',
      fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    try {
      fileIo.writeSync(file.fd, JSON.stringify(ids));
    } finally {
      fileIo.closeSync(file);
    }
  } catch (e) {
    hilog.warn(0x0000, 'StockWidget', 'write form ids failed: %{public}s', String(e));
  }
}

function readWidgetData(dir: string): WidgetData {
  try {
    const parsed = JSON.parse(fileIo.readTextSync(dir + '/widget-data.json')) as WidgetData;
    if (parsed && typeof parsed.value === 'string') {
      return parsed;
    }
  } catch (e) {
    // 首次添加卡片时还没有数据
  }
  return EMPTY;
}

function formIdOf(want: Want): string {
  const params = want.parameters;
  if (!params) {
    return '';
  }
  const id = params[formInfo.FormParam.IDENTITY_KEY];
  return id === undefined || id === null ? '' : String(id);
}

export default class EntryFormAbility extends FormExtensionAbility {
  onAddForm(want: Want): formBindingData.FormBindingData {
    const dir = this.context.filesDir;
    const id = formIdOf(want);
    if (id) {
      const ids = readFormIds(dir);
      if (!ids.includes(id)) {
        ids.push(id);
        writeFormIds(dir, ids);
      }
    }
    return formBindingData.createFormBindingData(readWidgetData(dir));
  }

  onUpdateForm(formId: string): void {
    const data = readWidgetData(this.context.filesDir);
    formProvider.updateForm(formId, formBindingData.createFormBindingData(data)).catch(() => {});
  }

  onRemoveForm(formId: string): void {
    const dir = this.context.filesDir;
    writeFormIds(dir, readFormIds(dir).filter((id: string) => id !== formId));
  }

  onAcquireFormState(want: Want): formInfo.FormState {
    return formInfo.FormState.READY;
  }
}
