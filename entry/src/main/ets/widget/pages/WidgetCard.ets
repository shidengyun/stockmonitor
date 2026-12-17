const EMPTY_VALUE: string = '—';
const storage = new LocalStorage();

@Entry(storage)
@Component
struct WidgetCard {
  @LocalStorageProp('value') value: string = EMPTY_VALUE;
  @LocalStorageProp('profit') profit: string = EMPTY_VALUE;
  @LocalStorageProp('profitPct') profitPct: string = '';
  @LocalStorageProp('dayPnl') dayPnl: string = EMPTY_VALUE;
  @LocalStorageProp('pending') pending: string = '0';
  @LocalStorageProp('updated') updated: string = '打开应用后更新';

  build() {
    FormLink({
      action: 'router',
      abilityName: 'EntryAbility',
      params: { message: 'widget' }
    }) {
      Column() {
        Row() {
          Text('持仓监控')
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor('#536861')
          Blank()
          Text(this.updated)
            .fontSize(10)
            .fontColor('#72867d')
        }
        .width('100%')

        Text(this.value)
          .fontSize(26)
          .fontWeight(FontWeight.Bold)
          .fontColor('#193e33')
          .margin({ top: 4 })
          .width('100%')
          .maxLines(1)

        Text('总盈亏 ' + this.profit + (this.profitPct ? '（' + this.profitPct + '）' : ''))
          .fontSize(12)
          .fontColor(this.profit.startsWith('+') ? '#a72e32' : this.profit.startsWith('-') ? '#117051' : '#536861')
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
          .margin({ top: 4 })

        Row() {
          Text('今日 ' + this.dayPnl)
            .fontSize(12)
            .fontColor('#536861')
          Blank()
          Text('待确认 ' + this.pending)
            .fontSize(12)
            .fontColor('#536861')
        }
        .width('100%')
        .margin({ top: 2 })
      }
      .width('100%')
      .height('100%')
      .padding(12)
      .backgroundColor('#ffffff')
      .borderRadius(16)
    }
  }
}
