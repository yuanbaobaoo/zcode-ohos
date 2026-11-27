// ZCode OHOS CUA 公共入口（spec 28）。
// entry 只依赖这里；内部实现、文件桥和系统 Kit 细节不穿透到 app shell。
export { ComputerControlService } from './src/main/ets/computerControl/ComputerControlService';
export { CuaCursorOverlay } from './src/main/ets/ui/CuaCursorOverlay';
