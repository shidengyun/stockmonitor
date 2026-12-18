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

  private profitColor(): string {
    if (this.profit.startsWith('+')) {
      return '#C43B32';
    }
    if (this.profit.startsWith('-')) {
      return '#0F7A57';
    }
    return '#7F8F87';
  }

  build() {
    FormLink({
      action: 'router',
      abilityName: 'EntryAbility',
      params: { message: 'widget' }
    }) {
      Column() {
        Row() {
          Row()
            .width(8)
            .height(8)
            .borderRadius(4)
            .backgroundColor('#1F6B56')
            .margin({ right: 6 })
          Text('股票监控')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor('#56695F')
            .letterSpacing(0.6)
          Blank()
          Text(this.updated)
            .fontSize(10)
            .fontColor('#98A69F')
            .maxLines(1)
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)

        Text(this.value)
          .fontSize(28)
          .fontWeight(FontWeight.Bold)
          .fontColor('#14241E')
          .margin({ top: 8 })
          .width('100%')
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })

        Row() {
          Text('总盈亏')
            .fontSize(11)
            .fontColor('#98A69F')
            .margin({ right: 6 })
          Text(this.profit + (this.profitPct ? '（' + this.profitPct + '）' : ''))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.profitColor())
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        .margin({ top: 4 })

        Row()
          .width('100%')
          .height(1)
          .backgroundColor('#E7EDE6')
          .margin({ top: 10, bottom: 8 })

        Row() {
          Column() {
            Text('今日盈亏')
              .fontSize(10)
              .fontColor('#98A69F')
            Text(this.dayPnl)
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor('#33473E')
              .margin({ top: 2 })
              .maxLines(1)
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1)

          Column() {
            Text('待确认')
              .fontSize(10)
              .fontColor('#98A69F')
            Text(this.pending)
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor('#33473E')
              .margin({ top: 2 })
              .maxLines(1)
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1)
        }
        .width('100%')
      }
      .width('100%')
      .height('100%')
      .padding(14)
      .alignItems(HorizontalAlign.Start)
      .backgroundColor('#FCFDFB')
      .borderRadius(18)
      .border({ width: 1, color: '#DCE4DC' })
    }
  }
}
