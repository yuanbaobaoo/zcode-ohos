// Agent cursor: exact upstream Mac CUA ghost-cursor PNG (128 canvas, #1F8CFF glow).
@Component
export struct CuaCursorOverlay {
  @StorageLink('agentCursorPulse') pulse: boolean = false;

  build() {
    Stack() {
      Image($r('app.media.agent_cursor'))
        .width(42)
        .height(42)
        .objectFit(ImageFit.Contain)
        .scale({ x: this.pulse ? 1.45 : 1, y: this.pulse ? 1.45 : 1 })
        .animation({ duration: 140, curve: Curve.EaseOut })
    }
    .width('100%')
    .height('100%')
    .backgroundColor(Color.Transparent)
  }
}
