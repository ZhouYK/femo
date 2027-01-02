# 更新日志

## 4.0.0

包含不兼容的改动，升级前请检查有没有用到下面三项，都没有用到的项目可以直接升级：

- **merge 策略**（`updatePolicy: 'merge'`）：`race` 的竞争规则和默认的 replace 策略统一，**有些写法升级后会丢失数据，而且不会报错**，见 [race 的竞争规则](#race-的竞争规则)（[#167](https://github.com/ZhouYK/femo/pull/167)）
- **已经废弃的 API**：全部移除，见 [移除的 API](#移除的-api)（[#168](https://github.com/ZhouYK/femo/pull/168)）
- **`suspense.persist`**：移除，依赖变化时不再挂起，见 [suspense.persist](#suspensepersist)（[#168](https://github.com/ZhouYK/femo/pull/168)）

建议升级后先在开发模式下运行一遍，没有改完的 `suspenseKey`、`persist`，以及部分丢失数据的 merge 写法会在控制台提示。

### race 的竞争规则

**两种策略下，`race` 都只保留最后一个。** 策略只决定怎样更新数据：replace 替换，merge 浅合并。

以前 merge 策略下，同时进行的多个 `race` 不会互相取消，结果按照发出的顺序合并。现在后面的 `race`（包括传入同步数据的）会取代前面还没有完成的，被取代的请求：

- 返回的数据全部丢弃，不会合并
- 返回的 promise 会 reject，`isRaceError` 为 `true`。请求本身失败时也一样，不再抛出原始错误

`useModel` 自动执行的 service、返回的 service 和 `useLocalService` 内部使用的就是 `race`，规则相同。

同时解决了 merge 策略下的两个问题：

- 同步 `race` 更新的数据，不会再被更早的请求覆盖（3.4.7 中列出的已知问题）
- 前面的请求很慢或者一直不返回时，后面的请求不用再等待

`useDerivedStateWithModel` 和请求之间的关系，两种策略也一致了，规则见 3.4.8。

#### 迁移

先搜索 `updatePolicy` 和 `GlueConflictPolicy.merge`，找到使用 merge 策略的节点，再检查有没有多个更新可能同时进行。同时满足下面的条件，不用修改：

- 同一时间只有一个请求，期间没有其他 `race`，也没有 `useDerivedStateWithModel` 更新它
- 请求不是在其他节点更新时的回调中用 `race` 发出的，包括 `onChange`、`onUpdate`、`subscribe`、`watch`、`useDerivedState`，以及 `useModel` 的 `onChange` 选项
- 没有用 `genRaceQueue` 管理它的更新，service 中也没有对它使用 `race`

**标有 ⚠️ 的写法升级后会丢失数据，而且不会报错。** 开发模式下，被取代的请求返回的数据丢失时，会在控制台提示，可以用来帮助查找。每个节点只提示一次，改好后请再运行一次，同一个节点可能还有其他地方需要修改。

用 `race` 清空、重置数据，或者后面的请求本来就没有某个字段时，也可能提示，确认不需要这些数据后可以忽略。

没有提示不代表没有问题，下面几种可能不会提示，需要自己检查：

- 最后一个请求也返回了这个字段，但其中只有旧数据和自己的部分，比如 `{ ...model(), user }`、`{ byId: { ...model().byId, [id]: detail } }`、`{ list: [...model().list, ...page] }`
- 乐观更新、轮询、`genRaceQueue`
- 被取代的请求失败，或者有请求一直没有返回

**同时加载多份数据**

| 以前的写法 | 升级后 | 改为 |
| :---- | :---- | :---- |
| ⚠️ 用 `useModel` 加载同一个节点的不同字段，包括多个组件、同一个组件中的多个 `useModel`，或者同一个 `service` 使用不同的参数 | 只有最后一个请求的数据，其他组件没有自己的数据。它们的 `successful` 也是 `true`；首次加载使用 `suspense.key` 时是 `false` | 拆成多个节点，需要合在一起时用 `useDerivedState` |
| ⚠️ 列表的每一项各自加载，保存到同一个节点：`{ [id]: detail }`、`{ byId: { ...model().byId, [id]: detail } }` | 只有最后一项的数据 | 每一项使用自己的节点：`useModel(null, () => fetchDetail(id), [id])`；或者用一个请求加载 |
| ⚠️ 连续调用 `model.race(fetchList())`、`model.race(fetchUser())` | 只有最后一个请求的数据 | 合成一个 `race`，在里面用 `Promise.all`。一个失败时全部没有数据，需要保留成功的，用 `Promise.allSettled` |
| ⚠️ 同时加载多页，追加到列表：`{ list: [...model().list, ...page] }` | 只追加最后一个请求的数据 | 上一页加载完成后，再加载下一页 |
| ⚠️ service 同步返回当前数据或者部分数据：`(state) => id ? fetchDetail(id) : state`、`() => ({ tab })` | 其他组件的请求被取代 | 拆成多个节点 |
| ⚠️ 最后一个请求失败，依赖前面请求的数据 | 前面的请求已经被取代，保持原来的数据，错误只出现在最后一个组件中 | 失败后重新请求 |

**请求期间更新数据**

| 以前的写法 | 升级后 | 改为 |
| :---- | :---- | :---- |
| ⚠️ 用 `model.race({ page: 2 })` 或者 `model.race(Promise.resolve({ page: 2 }))`（3.4.7 中建议的写法）更新其他字段 | 请求的数据全部丢失 | `model({ page: 2 })`，并且请求不要返回 `page`，否则会覆盖它 |
| ⚠️ service 中返回或者等待同一个节点的 `model.race(...)` | 取代了自己，没有数据，也没有 `error`。服务端渲染使用 `suspense.key` 时会报错 | 直接返回请求；中间的数据用 `model(...)` 更新 |
| ⚠️ 乐观更新，用 `race` 提交 | 被其他更新取代后，不知道提交是否成功，可能没有回滚，或者错误地回滚 | 提交不使用 `race`：先 `model({ like: 1 })`，再 `model(await post())`，失败时用 `model(...)` 回滚 |
| ⚠️ `useDerivedStateWithModel` 在请求期间因为依赖变化更新了这个节点，或者请求期间才挂载 | 请求被取代。`useModel` 在同一次渲染中自动发出的请求不受影响，比如首次加载，或者请求和派生使用同一个依赖 | 用 `useDerivedState` 计算，不写回节点 |
| ⚠️ 在节点 A 更新时的回调（`onChange`、`subscribe`、`watch`、`useDerivedState` 等）中调用 `B.race(请求)`，请求完成前 A 又用 `race` 更新 | B 的请求被取消，即使这次没有给 B 发新的请求。比如切换 tab 时分别加载不同的节点，前一个 tab 的数据会丢失 | B 的数据仍然需要时，改为 `B(请求)`，但是 B 连续请求时不再有竞争保护；不需要时（比如取消选中）不用修改 |
| ⚠️ 用 `model.race` 轮询，请求的时间比间隔长 | 每次都被下一次取代，数据一直不更新 | 上一次结束后，再发下一次 |

**其他**

| 以前的写法 | 升级后 | 改为 |
| :---- | :---- | :---- |
| ⚠️ 用 `genRaceQueue` 管理 `model(请求)` | 以前 merge 策略下不起作用，现在只保留最后一个。不同的节点共用一个队列时也会互相取消，`clear()` 会取消还没有完成的请求 | 都需要保留时，不要放进同一个队列 |
| 调用 `model.race(...)` 没有写 `catch` | 被取代时，出现未处理的 rejection | 加上 `catch`，用 `isRaceError` 判断 |
| `await`、`Promise.all` 等待多个 `race` | 被取代的会 reject | 合成一个 `race`，或者用 `isRaceError` 判断 |

`model(...)` 不处理竞争，不会取代请求，也不会被 `race` 取代，适合更新和请求不同的字段。需要注意：

- 请求返回相同的字段时，会覆盖它更新的数据
- 用它发出请求（`model(fetchList())`）时，先发出的如果后返回，会覆盖新的数据
- 直接调用时不会改变组件的 `loading`，需要时使用 `useModel` 返回的 model

### 移除的 API

| 移除的 API | 改为 |
| :---- | :---- |
| `gluer` | `glue`，直接改名 |
| `useLight`、`useSkipOnce` | `useUpdateEffect`，直接改名 |
| `useIndividualModel` | `useModel`，直接改名。⚠️ 如果传入的是组件外的 model，需要改为 `useModel(() => model())`：前者会复制一份数据，直接改名后会共用外部的 model，组件中的修改会影响其他地方 |
| `options.suspenseKey` | `options.suspense.key`。⚠️ JavaScript 项目，以及 TypeScript 中通过变量或者展开传入、并且还有其他有效的选项时，不改也不会报错，但是不会再挂起，页面会先显示没有数据的状态。请搜索 `suspenseKey` 全部修改；开发模式下会在控制台提示，每个 key 一次，最多 10 个 |
| `options.suspense.persist` | 使用返回的 `loading` 判断，或者用 React 的 `key` 重新挂载组件，见下面的说明 |
| `useSubscribe` | 在 `useEffect` 中使用 `subscribe`，见下面的说明 |
| `runtimeVar` | 内部使用的变量，没有替代 |
| 类型 `GluerReturn`、`GluerReturnFn` | `FemoModel`、`GlueReturnFn` |
| 类型 `RuntimeVar`、`RuntimeUpdateOrigin` | 内部使用的类型，没有替代 |

#### suspense.persist

开启 `persist` 后，依赖变化时组件会再次挂起。但是多个组件使用同一个 key 时，可能会不停地请求（[#177](https://github.com/ZhouYK/femo/issues/177)）；快速切换依赖时，可能会一直显示其他依赖的数据（[#178](https://github.com/ZhouYK/femo/issues/178)）。移除后，只有首次加载会挂起。

⚠️ JavaScript 项目，以及 TypeScript 中通过变量传入时，不改也不会报错，但是依赖变化后、请求返回之前，页面会继续显示上一次的数据，不再显示 `fallback`。请搜索 `persist` 全部修改；开发模式下会在控制台提示，每个 key 一次，最多 10 个。

```jsx
// 之前
const [user] = useModel(null, () => getUser(id), [id], { suspense: { key: `user-${id}`, persist: true } });

// 之后，推荐：不使用 suspense，用 loading 判断
const [user, , { loading, error }] = useModel(null, () => getUser(id), [id]);
if (loading) return '加载中';
if (error) return '加载失败';

// 之后，需要使用 suspense：去掉 persist，用 React 的 key 重新挂载组件
// Boundary 是错误边界，代码见 README
<Suspense fallback="加载中">
  <Boundary key={id} onRetry={() => clearSuspenseError(`user-${id}`)}><User id={id} /></Boundary>
</Suspense>
```

用 `loading` 时需要注意：

- 以前使用相同 key 的组件，首次加载时共用一个请求，改为 `loading` 后会各自请求。需要共用时，把数据保存在组件外的 model 中，只在一个组件中加载，其他组件用 `useModel(model)` 读取
- 服务端渲染只会输出“加载中”，数据由浏览器重新请求。需要在服务端输出数据时，用 React 的 `key`

用 React 的 `key` 时需要注意：

- ⚠️ 切换后请求失败时，没有数据（`persist` 会保留上一次的数据），直接使用 `user.name` 会报错，没有错误边界时整个页面会变成空白。需要添加错误边界，放在 `Suspense` 里面，并且用 `key` 重置，否则切换到其他参数后仍然会停在错误的状态，见 [README](https://github.com/ZhouYK/femo#suspense-retry)
- 组件内部的状态会重置，需要保留的状态放到外层组件中
- ⚠️ 数据保存在组件外的 model 时，不同的参数不要使用同一个 model，否则快速切换后仍然可能显示其他参数的数据。改为每个参数一个 model，见 [README](https://github.com/ZhouYK/femo#persist)

#### useSubscribe

```js
// 之前
useSubscribe([model], (value) => report(value));
// 之后
useEffect(() => subscribe([model], (value) => report(value)), []);
```

`useSubscribe` 在渲染时订阅，组件挂起时会重复执行回调，卸载后也不会停止（[#75](https://github.com/ZhouYK/femo/issues/75)），改为 `useEffect` 后不会再出现。其他不同的地方：

- 渲染之后、挂载之前的更新不会通知。默认会在挂载时用最新的值执行一次回调，所以只有第三个参数为 `false` 时会受影响
- 服务端渲染时不会执行回调

### 修复

- 使用 `suspense.key` 的组件卸载时，不再删除其他组件正在加载的缓存，避免重复请求。比如两个组件互换参数，或者关闭一个组件时，另一个组件正在加载相同的数据（[#181](https://github.com/ZhouYK/femo/pull/181)）

### 已知问题

- 3.5.1 中列出的已知问题，除了和 `persist` 有关的两个（[#177](https://github.com/ZhouYK/femo/issues/177)、[#178](https://github.com/ZhouYK/femo/issues/178)），以及上面提到的 merge 策略的两个问题，其他仍然存在

## 3.5.1

修复使用 `suspense.key` 首次加载后，`successful` 和 `error` 不正确的问题，公开的 API 没有变化。没有使用 `suspense.key` 的项目不受影响。

升级前请检查使用了 `suspense.key` 的组件，以下代码的行为会变化：

- 首次加载成功后，`successful` 从一直是 `false` 变为 `true`，根据它执行的 effect 和显示的内容会生效
- 首次加载失败后，`error` 有值，`if (error) throw error` 这样的代码会进入错误边界

### Suspense

- 修复使用 `suspense.key` 首次加载后，`useModel` 返回的 `successful` 一直是 `false`，失败时也没有 `error` 的问题。现在和不使用 suspense 时一致，可以直接拿到失败的原因（[#175](https://github.com/ZhouYK/femo/pull/175)）：

  ```jsx
  const [user, , { error }] = useModel(null, () => getUser(id), [id], {
    suspense: { key: `user-${id}` },
  });
  if (error) throw error;
  ```

- 开启 `persist` 后，依赖变化发出的请求失败时，使用同一个 key 的新组件也可以拿到 `error`（[#175](https://github.com/ZhouYK/femo/pull/175)）

### 已知问题

- 开启 `persist` 后，以下情况会不停地请求（[#177](https://github.com/ZhouYK/femo/issues/177)）。规避办法见 [README](https://github.com/ZhouYK/femo#persist)：
  - 在 React 18、19 中，多个组件使用同一个 `suspense.key`，依赖同时变化，或者其中一个已经挂载后再新增一个
  - 在 React 18 中，key 没有包含依赖，并且用到 `startTransition` 时快速切换依赖，只有一个组件时也会这样
- 开启 `persist` 后，快速切换依赖，页面可能会一直显示另一个依赖的数据。比如从 a 切换到 b，b 还没有返回就切换回 a，页面会一直显示 b 的数据（[#178](https://github.com/ZhouYK/femo/issues/178)）。规避办法见 [README](https://github.com/ZhouYK/femo#persist)
- 两个组件使用不同的 key 加载同一个 model 时，请求被取代的组件 `successful` 仍然是 `false`
- 对 `useModel` 返回的 model 使用 `useDerivedStateWithModel` 时，首次加载后的 `successful` 和 `error` 仍然可能被清掉
- 3.5.0 中列出的其他已知问题仍然存在

## 3.5.0

新增 `clearSuspenseError`，加载失败后点击重试时，可以确保重新请求。没有修改现有的行为，可以直接升级。

### Suspense

- 新增 `clearSuspenseError(key)`，清除这个 `suspense.key` 失败的结果，在错误边界中重试之前调用，重新渲染时会马上重新请求（[#173](https://github.com/ZhouYK/femo/pull/173)）：

  ```jsx
  <Boundary onRetry={() => clearSuspenseError(`user-${id}`)}>
    <Suspense fallback="加载中"><User id={id} /></Suspense>
  </Boundary>
  ```

  正在进行的请求和成功的数据不受影响。错误边界中有多个 key 时，需要逐个调用，详见 [README](https://github.com/ZhouYK/femo#clearSuspenseError)

### 已知问题

- 不调用 `clearSuspenseError`，也不在重试时更换 key 时，点击重试仍然可能不会重新请求，和 3.4.10 一样（[#120](https://github.com/ZhouYK/femo/issues/120)）
- 使用 `suspense.key` 首次加载后，`useModel` 返回的 `successful` 一直是 `false`，失败时也没有 `error`，和之前的版本一样（[#172](https://github.com/ZhouYK/femo/issues/172)）
- 3.4.9 中列出的已知问题仍然存在

## 3.4.10

减少加载失败后点击重试却没有重新请求的情况，公开的 API 没有变化，可以直接升级。没有使用 `suspense.key` 的项目不受影响。

### Suspense

- 减少页面上有多个错误边界，里面的组件都加载失败时，点击重试却没有重新请求的情况。调用 `useModel` 的组件因为没有数据而抛错时，失败的结果通常只保留约 100 毫秒，之后点击重试就会重新请求（[#134](https://github.com/ZhouYK/femo/pull/134)）
- 多个组件在同一个 `Suspense` 中互相等待时，失败的结果仍然会保留更久，避免不停地请求

### 已知问题

- 以下情况中，点击重试仍然可能不会重新请求，并且可能持续几秒（测试中最长约 6 秒）。可以过几秒再点，需要每次都重新请求时，请在重试时更换 `suspense.key`，写法见 [README](https://github.com/ZhouYK/femo#options)（[#120](https://github.com/ZhouYK/femo/issues/120)）：
  - 由子组件因为没有数据而抛错，和之前的版本一样
  - React 同时重试多个独立的组件，主要出现在 React 19 中。只有两个错误边界时也可能遇到，和点击的时机有关
  - 主线程繁忙，点击先于清理失败结果的定时器执行，这时再点一次就可以
- 3.4.9 中列出的已知问题仍然存在

## 3.4.9

修复 service 抛错或者组件挂起后，过期的请求可能没有取消的问题，公开的 API 没有变化，可以直接升级。

### 数据更新

- 修复 `useModel` 的 service 抛错，或者组件因为 `suspense.key` 挂起后，在 `onChange` 中发出的链式请求不能被下一次更新取消，过期的数据写进 model 的问题。浏览器和服务端渲染都会遇到（[#146](https://github.com/ZhouYK/femo/pull/146)）

### 构建

- 升级构建工具（Babel、terser 等），构建产物的写法有变化，UMD 略小，逻辑和支持的语法不变（[#165](https://github.com/ZhouYK/femo/pull/165)）

### 已知问题

- 3.4.8 中列出的已知问题仍然存在

## 3.4.8

修复 `useDerivedStateWithModel` 会取消 `useModel` 的请求，以及 `loading` 可能一直不结束的问题，公开的 API 没有变化。

### useDerivedStateWithModel

以下问题见 [#163](https://github.com/ZhouYK/femo/pull/163)：

- 修复首次加载，或者切换依赖时，会取消 `useModel` 自动发出的请求，页面一直没有数据的问题
- 修复 model 在其他地方更新后，即使写回的数据没有变化，也会取消请求的问题
- 修复传入 `useModel` 等 hook 返回的 model 时，在其他地方更新 model 后收不到通知的问题
- 修复 reducer 每次返回新的对象，或者使用 merge 策略时，多个 `useDerivedStateWithModel` 使用同一个 model 会无限渲染的问题

⚠️ 以下行为有变化：

- 写回 model 时不再重复执行 reducer；merge 策略下，写回的数据没有变化时不再触发 `onChange`
- 传入 `useModel` 返回的 model，同一个组件的两个 `useDerivedStateWithModel` 都改变数据时，以第一个的结果为准，和直接传入 model 一致
- 写回 model 时，如果没有取消请求，`useModel` 返回的 `successful` 和 `error` 不再被清除
- 请求还没有完成时，用 `model(data)` 更新，请求不再被误取消，返回后会覆盖 `data`，和没有使用 `useDerivedStateWithModel` 时一致。需要取消请求时使用 `model.race(data)`

### 请求状态

以下问题见 [#162](https://github.com/ZhouYK/femo/pull/162)：

- 修复切换依赖后 `loading` 可能一直不结束的问题：React 17、18 的 StrictMode 开发模式，以及 React 18、19 中使用 `startTransition` 切换时
- 修复 React 17、18 的 StrictMode 开发模式下，切换依赖重新请求时不显示 `loading` 的问题

### 已知问题

- `useDerivedStateWithModel` 写回的数据有变化时，手动发出的请求（`model.race(...)`、`useModel` 返回的 `service`）仍然会被取消，和之前的版本一样。切换参数时需要重新请求，请放在 `useModel` 的 service 中，由依赖触发
- 请求期间才挂载的 `useDerivedStateWithModel` 会取消请求，和之前的版本一样
- `suspense` 首次加载期间，`useDerivedStateWithModel` 的依赖又变化时，请求返回后会覆盖计算的结果
- `suspense.persist` 和 `startTransition` 一起使用时，请求的数据可能被 `useDerivedStateWithModel` 重新计算的结果覆盖，和之前的版本一样
- 3.4.7 以及 3.4.2、3.4.3 中列出的已知问题，除了 #125、#128 以外仍然存在

## 3.4.7

修复 merge 策略下旧请求的数据覆盖新数据的问题，公开的 API 没有变化，可以直接升级。没有使用 merge 策略（`updatePolicy: 'merge'`）的项目不受影响。

### 数据更新

以下问题都只出现在 merge 策略下，`useModel` 的 service 也一样（[#158](https://github.com/ZhouYK/femo/pull/158)）：

- 修复同时进行多个 `race` 时，先完成的请求的数据，在后面的请求完成时又被合并一次，覆盖期间的其他更新的问题（包括 `model(...)`、`model.silent(...)`、`model.race(...)` 和 `reset`）
- 修复多个 `race` 都在等待前面的 `race` 时，可能没有按照发出的顺序更新，最后留下更早的数据的问题

同步 `race` 的数据被更早发出的请求覆盖后，以前可能在后面的请求完成时又恢复，现在不会再恢复。

### 已知问题

- merge 策略下，请求还没有完成时，用同步数据更新 model（`model(...)` 或 `model.race(...)`），请求完成后，相同的字段会被请求的结果覆盖。需要保留后面的数据时，可以传入 promise：`model.race(Promise.resolve(data))`，它会等前面的请求完成后再更新
- 3.4.2、3.4.3 中列出的已知问题，除了 #125、#128 以外仍然存在

## 3.4.6

修复 merge 策略下请求失败时丢失数据的问题，公开的 API 没有变化，可以直接升级。没有使用 merge 策略（`updatePolicy: 'merge'`）的项目不受影响。

### 数据更新

- 修复 merge 策略下，同时进行的多个 `race` 中，先发出的失败、后发出的成功时，model 中原有的数据丢失的问题（[#147](https://github.com/ZhouYK/femo/pull/147)）。`useModel` 的 service 也一样。3.2.0 加入 merge 策略时就有这个问题

### 文档

- 说明怎样自己取消被取代的请求（[#148](https://github.com/ZhouYK/femo/pull/148)）
- 说明 `watch` 的多个依赖需要一起更新时，合成一个节点（[#142](https://github.com/ZhouYK/femo/pull/142)）

### 已知问题

- merge 策略下，还有 `race` 没有完成时，用同步数据更新 model（`model(...)` 或 `model.race(...)`），相同的字段可能被更早发出的 `race` 的结果覆盖
- 3.4.2、3.4.3 中列出的已知问题，除了 #125、#128 以外仍然存在

## 3.4.5

修复 React 16.8 到 16.13 不能引入 femo 的问题，并减小打包体积。功能和公开的 API 没有变化，可以直接升级。

### 兼容性

- 修复 React 16.8 到 16.13 引入 femo 时报错 `Cannot find module 'react/jsx-runtime'` 的问题（[#139](https://github.com/ZhouYK/femo/pull/139)）。React 16.14 及以上版本不受影响

### 打包

- 增加 `sideEffects`，构建工具可以去掉没有用到的代码（[#76](https://github.com/ZhouYK/femo/issues/76)）。引入了 femo 但没有使用时，之前会保留 7～9 KB（gzip 后约 3 KB）
- `package.json` 中写明类型声明的位置（`types`）

### 已知问题

3.4.2、3.4.3 中列出的已知问题，除了 #125、#128 以外仍然存在。

## 3.4.4

修复使用 `ReactDOM.render` 时派生状态可能死循环的问题，公开的 API 没有变化，可以直接升级。使用 `createRoot` 的项目不受影响。

### 派生状态

- 修复使用 `ReactDOM.render`（包括 React 17）时，派生 hook 的依赖中有每次渲染都新建的值（比如 `{}`），更新 model 后可能死循环，页面卡死的问题（[#125](https://github.com/ZhouYK/femo/issues/125)）

  3.4.2 中写的是有多个派生 hook 时才会出现。实际上只有一个派生 hook，但是其他地方也监听了同一个 model（比如 `useModel`、`onChange`）时，也会死循环，这次一起修复了

  依赖中仍然建议不要放每次渲染都新建的值，否则每次渲染都会重新计算

### 已知问题

3.4.2、3.4.3 中列出的已知问题，除了 #125、#128 以外仍然存在。

## 3.4.3

修复 `useDerivedStateWithModel` 累积数据时丢失更新的问题，公开的 API 没有变化。没有用 `useDerivedStateWithModel` 累积数据（比如消息列表）的项目可以直接升级，否则请先看下面的 ⚠️。

### 派生状态

- 修复 React 18、19 中，`useDerivedStateWithModel` 的依赖更新和切换在同一批，切换时 callback 抛出 promise，期间依赖再次更新，累积的数据丢失同一批中的更新的问题（[#128](https://github.com/ZhouYK/femo/issues/128)）

  ⚠️ 挂起期间只更新了其他依赖（消息没有变化）时，同一条消息可能会多记录一次，和没有挂起时一样。请按 id 去重

  ⚠️ 挂起期间把 model 设置回原来的数据，再更新依赖时，没有写入 model 的更新仍然会保留。3.4.2 中不会保留

### 已知问题

3.4.2 中列出的已知问题，除了 #128 以外仍然存在。和这次修复有关的：

- 其他组件挂起、挂起期间 model 在其他地方被更新过，或者切换到其他 model 后没有完成又换回来时，仍然可能丢失更新。累积的数据建议在收到消息的地方直接更新 model
- 同时更换传入的 model 并挂起时，之前的 model 的数据仍然可能写进新的 model（[#127](https://github.com/ZhouYK/femo/issues/127)），并且会包含原来丢失的更新。可以给组件加上随 model 变化的 `key`

## 3.4.2

修复 `useDerivedState`、`useDerivedStateWithModel` 切换依赖时的两个问题，公开的 API 没有变化。如果 callback 可能抛错，或者会累积数据（比如消息列表），升级前请先看下面的 ⚠️。

### 派生状态

- 修复依赖移除或更换 model 后，之前的 model 更新时仍然会重新计算，导致显示错误的数据的问题（[#109](https://github.com/ZhouYK/femo/issues/109)）
- 修复 React 18、19 中，切换依赖时 callback 抛错，错误边界收不到错误，页面继续显示之前的数据，并且不再更新的问题（[#124](https://github.com/ZhouYK/femo/issues/124)）

  callback 抛出 promise 时也有同样的问题，现在会显示 `Suspense` 的加载中（包括 React 17）

  ⚠️ 之前被忽略的错误现在会正常抛出。如果 callback 可能抛错，请确认外层有错误边界，否则 React 会卸载整个页面

  ⚠️ 切换依赖时 callback 抛出 promise，并且用到之前的数据来累积（比如 `(prev) => [...prev, message()]`）时，恢复后会重新计算，可能出现重复的记录。请按 id 去重，或者在收到消息的地方直接更新 model，不在 callback 中累积

  ⚠️ `useDerivedStateWithModel` 所在的页面挂起期间，依赖更新后会马上写入 model，不再等到页面恢复。其他监听了这个 model 的地方会更早收到通知，恢复后 `onUpdate` 可能会多执行一次

### 已知问题

下面是派生状态的问题，除了注明的以外，3.4.1 也有。3.4.1 中列出的已知问题仍然存在。

- 使用 `ReactDOM.render` 时，多个派生 hook 监听同一个 model，并且依赖中有每次渲染都新建的值（比如 `{}`），更新后会死循环（[#125](https://github.com/ZhouYK/femo/issues/125)）。请用 `useMemo`、`useCallback` 保持依赖不变
- 同时更换传入的 model 和依赖并挂起，期间共用的依赖更新时，会把之前的数据写进新的 model（[#127](https://github.com/ZhouYK/femo/issues/127)）。可以给组件加上随 model 变化的 `key`
- `useDerivedStateWithModel` 的依赖更新和切换在同一批，切换后挂起时，累积的数据可能会丢失这次更新（[#128](https://github.com/ZhouYK/femo/issues/128)）
- `useDerivedStateWithModel` 所在的页面挂起期间，累积的数据在少数情况下仍然可能丢失一次更新，3.4.1 中有些不会丢失，详见 [#130](https://github.com/ZhouYK/femo/pull/130)。累积的数据建议在收到消息的地方直接更新 model

## 3.4.1

主要修复 `suspense.key` 不停地发起请求的问题，公开的 API 没有变化。使用 `suspense.key` 的项目升级前，请先看下面的 ⚠️。

### 加载状态

- 修复多个组件加载同一个 model 时，先发起的组件一直处于 loading 的问题。现在会等到取代它的更新结束（[#108](https://github.com/ZhouYK/femo/issues/108)）

### Suspense

- 修复使用 `suspense.persist` 且 `key` 不变时，在 `startTransition` 或 `useDeferredValue` 中改变依赖会不停地发起请求的问题（[#112](https://github.com/ZhouYK/femo/issues/112)）
- 修复同一个 `Suspense` 中有多个组件使用 `suspense.key` 时，首次加载可能一直不显示，并不停地发起请求的问题。React 18 开发模式的 `StrictMode` 中，只有一个组件时也会这样（[#114](https://github.com/ZhouYK/femo/issues/114)）

  ⚠️ 首次加载的结果现在会保留到组件挂载。没有挂载时大约 1 秒后清理，还有其他 `suspense.key` 的请求没有结束时会更久，一般不超过 5 秒。在这期间，首次渲染的 key 和依赖都相同的组件会直接使用它。请确保不同的请求使用不同的 key

  ⚠️ 首次加载失败，并且组件因为没有数据而报错时，React 重试不再自动重新请求，会由错误边界处理。在错误边界中重试会重新请求。但是如果请求成功了，组件因为返回的数据报错（比如返回 `{ code: 500 }`），清理之前重试仍会使用这份数据。需要重试的情况，请在 service 中抛出错误

  ⚠️ 服务端同时有全局的 `window` 和 `document` 时（比如使用了 jsdom），会被当成浏览器，先后到达的请求也可能使用同一份缓存，请不要在这种环境中使用 `suspense.key` 加载用户的数据
- 修复使用组件外的 model 和 `suspense.key` 时，在 `startTransition` 中更换组件的 `key` 重新加载，会不停地发起请求的问题

### 废弃

- 废弃 `useSubscribe`，将在 4.0 移除，目前仍然可以使用。它和 `Suspense` 一起使用时回调会重复执行（[#75](https://github.com/ZhouYK/femo/issues/75)），请改为在 `useEffect` 中使用 `subscribe`：`useEffect(() => subscribe([model], callback), [])`

### 已知问题

- 多个错误边界中的组件都加载失败、反复重试时，有时点击重试不会重新请求，过几秒才恢复（[#120](https://github.com/ZhouYK/femo/issues/120)）。3.4.0 在 React 17 中每次都会重新请求，在 React 18/19 中则可能一直加载。需要每次都重新请求时，请在重试时更换 `suspense.key`，写法见 [README](https://github.com/ZhouYK/femo#options)
- 渲染时修改组件外的 model，并且同一个 `Suspense` 中有多个组件用 `suspense.key` 加载时，仍然会一直不显示，并不停地发起请求（[#116](https://github.com/ZhouYK/femo/issues/116)）
- 在 React 17，以及使用 `ReactDOM.render` 的 React 18 中，用 `suspense` 加载组件外的 model 可能会无限渲染（[#103](https://github.com/ZhouYK/femo/issues/103)）。规避办法见 [README](https://github.com/ZhouYK/femo#options)
- 更换传给 `useModel` 的 model 后，之前的请求结束时，会改变新 model 的加载状态和错误（[#110](https://github.com/ZhouYK/femo/issues/110)）。可以给组件加上随 model 变化的 `key`
- 浏览器中被丢弃的渲染（比如 Suspense 挂起、渲染时抛错）会残留订阅（[#75](https://github.com/ZhouYK/femo/issues/75)）

## 3.4.0

新增 `SuspenseProvider`，修复服务端渲染串用数据的问题。只在浏览器中渲染的项目可以直接升级。

### 服务端渲染

- 新增 `SuspenseProvider`，在服务端为每个请求提供单独的 suspense 缓存。它不隔离组件外的 model，也不支持 React 17 的服务端渲染，详见 [README](https://github.com/ZhouYK/femo#SuspenseProvider)
- 修复 `suspense.key` 会在不同的请求之间串用数据，以及同时到达的请求会依次等待的问题（[#98](https://github.com/ZhouYK/femo/issues/98)）

  ⚠️ 在服务端渲染中使用 `suspense.key`，需要在 `Suspense` 外层添加 `SuspenseProvider`，否则会报错。使用 `Inject` 生成的 key，或者只在浏览器中渲染，不需要修改

  ⚠️ 同时到达的请求不再依次等待。如果 service 中对组件外的 model 使用了 `race`，不同的请求会互相竞争，被竞争掉的请求会报错，由浏览器重新加载
- 修复使用 `renderToString` 渲染 `Inject` 的组件时，缓存会一直增长的问题

### 类型

- 修复使用 React 19 的 TypeScript 项目引入 femo 会报类型错误，导致 Next.js 构建失败的问题（[#100](https://github.com/ZhouYK/femo/issues/100)）

### 文档

- README 改正 `Inject` 的示例，说明 `suspense.key` 需要怎样包含请求参数，以及在服务端渲染中怎样存放用户的数据

### 已知问题

- 浏览器中被丢弃的渲染（比如 Suspense 挂起、渲染时抛错）会残留订阅（[#75](https://github.com/ZhouYK/femo/issues/75)）
- React 17/18 开发模式的 StrictMode 下，`useModel` 传入初始值时，首次加载的 `onChange` / `onUpdate` 可能执行两次。生产环境不受影响（[#75](https://github.com/ZhouYK/femo/issues/75)）

## 3.3.4

本次只修复问题，没有 API 变更。浏览器中的行为和 3.3.3 一致。

### 服务端渲染

- 修复服务端渲染时使用 hook 会一直残留订阅，造成内存泄漏的问题。没有挂载的订阅会在约 10 秒后自动解除（[#96](https://github.com/ZhouYK/femo/pull/96)）

  ⚠️ 在服务端，如果请求超过 10 秒才完成，对应的 `onChange` / `onUpdate` 不会执行

### 已知问题

- 仍不建议在服务端渲染中使用 hook：不同请求使用相同的 `suspense.key` 时可能串用数据，详见 [README](https://github.com/ZhouYK/femo#ssr)
- 浏览器中被丢弃的渲染（比如 Suspense 挂起、渲染时抛错）会残留订阅（[#75](https://github.com/ZhouYK/femo/issues/75)）
- React 17/18 开发模式的 StrictMode 下，`useModel` 传入初始值时，首次加载的 `onChange` / `onUpdate` 可能执行两次。生产环境不受影响（[#75](https://github.com/ZhouYK/femo/issues/75)）

## 3.3.3

本次只修复问题，没有 API 变更。

### Hooks

- 修复组件中多个异步更新重叠时，后完成的更新不会刷新当前组件，导致页面和 model 不一致的问题。普通异步更新，以及 `merge` 策略下的 `race` 都受影响（[#94](https://github.com/ZhouYK/femo/pull/94)）
- 修复 React 17 下，`useDerivedState`、`useDerivedStateWithModel` 依赖 model 时，显示可能落后一次更新的问题（[#73](https://github.com/ZhouYK/femo/issues/73)）
- 修复 `useDerivedState`、`useDerivedStateWithModel`、`useBatchDerivedModel` 的 callback 返回函数时，得到错误数据的问题（[#94](https://github.com/ZhouYK/femo/pull/94)）

  ⚠️ 返回的函数现在会作为数据保存，不会再被当作更新函数执行。如果使用了 `() => (state) => newState` 这种不符合类型声明的写法，需要改为直接返回新的数据

### 文档

- README 更新到 3.x，补充竞态、服务端渲染和废弃 API 的说明（[#74](https://github.com/ZhouYK/femo/issues/74)）

### 已知问题

- 服务端渲染时使用 hook 会残留订阅，造成内存泄漏（[#75](https://github.com/ZhouYK/femo/issues/75)）
- React 17/18 开发模式的 StrictMode 下，`useModel` 传入初始值时，首次加载的 `onChange` / `onUpdate` 可能执行两次。生产环境不受影响（[#75](https://github.com/ZhouYK/femo/issues/75)）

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
