// CUA 指针页面壳：真正的 UI 与资源在 cua HAR（spec 28）。
import { CuaCursorOverlay } from 'cua';

@Entry
@Component
struct CursorOverlay {
  build() {
    Stack() {
      CuaCursorOverlay()
    }
    .width('100%')
    .height('100%')
    .backgroundColor(Color.Transparent)
  }
}
