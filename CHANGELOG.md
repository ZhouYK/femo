# 更新日志

## 未发布

- 修复组件中多个普通异步更新重叠时，页面显示的数据可能和 model 不一致的问题
- 修复 `useDerivedState`、`useDerivedStateWithModel`、`useBatchDerivedModel` 的 callback 返回函数时，得到错误数据的问题。返回的函数会作为数据保存，不会被执行
- 修复 React 17 下，`useDerivedState`、`useDerivedStateWithModel` 依赖 model 时，显示可能落后一次更新的问题（[#73](https://github.com/ZhouYK/femo/issues/73)）

## 3.3.2

本次只修复问题，没有 API 变更。

### 异步与竞态

- 修复普通异步更新结束后，旧的 `race` 请求可能覆盖新请求的问题（[#66](https://github.com/ZhouYK/femo/issues/66)）
- 修复 `onChange` 等回调抛错后，model 不再响应后续更新的问题（[#65](https://github.com/ZhouYK/femo/issues/65)）
- 修复在回调中更新其他 model 后，后续的 `race` 不再受竞态保护的问题（[#72](https://github.com/ZhouYK/femo/issues/72)）

### Hooks

- 修复 service 返回同步数据，或者 `clonedModel.race` 传入同步数据时，当前组件不刷新的问题（[#90](https://github.com/ZhouYK/femo/pull/90)）
- 修复 React 18/19 的 StrictMode 下，`useModel`、`useLocalService` 的异步更新一直处于 loading 的问题（[#70](https://github.com/ZhouYK/femo/issues/70)）
- 修复 React 19 中，组件经 `Activity` 隐藏再显示后不再更新的问题。隐藏期间的数据和状态变更，重新显示后可以看到，但不会补发 `onChange` / `onUpdate`（[#71](https://github.com/ZhouYK/femo/issues/71)）
- 修复开发模式下，首次异步加载不触发 `onChange` / `onUpdate` 的问题（[#71](https://github.com/ZhouYK/femo/issues/71)）
- 修复 `useDerivedState`、`useDerivedStateWithModel` 卸载后没有解除订阅的问题（[#67](https://github.com/ZhouYK/femo/issues/67)）

### 构建

- 修复在浏览器中直接使用 UMD 包时，异步更新报错 `process is not defined` 的问题（[#68](https://github.com/ZhouYK/femo/issues/68)）

### 已知问题

- React 17 下，`useDerivedState` 依赖 model 时，显示可能落后一次更新（[#73](https://github.com/ZhouYK/femo/issues/73)）
- React 17/18 开发模式的 StrictMode 下，`useModel` 传入初始值时，首次加载的 `onChange` / `onUpdate` 可能执行两次。生产环境不受影响（[#75](https://github.com/ZhouYK/femo/issues/75)）
