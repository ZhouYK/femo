<a href="https://996.icu"><img src="https://img.shields.io/badge/link-996.icu-red.svg"></a>
[![CI](https://github.com/ZhouYK/femo/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/ZhouYK/femo/actions/workflows/ci.yml)
[![NPM version](https://img.shields.io/npm/v/femo.svg?style=flat)](https://www.npmjs.com/package/femo)
[![NPM downloads](http://img.shields.io/npm/dm/femo.svg?style=flat)](https://www.npmjs.com/package/femo)
![package size](https://img.shields.io/bundlephobia/minzip/femo.svg?style=flat)
![license](https://img.shields.io/github/license/ZhouYK/femo.svg)
# femo

*拒绝反直觉，直观地管理数据*

当前文档对应 3.x 版本，每个版本的变更见[更新日志](https://github.com/ZhouYK/femo/blob/master/CHANGELOG.md)。旧版本文档：[2.x](https://github.com/ZhouYK/femo/tree/v2.12.1)、[1.x](https://github.com/ZhouYK/femo/tree/v1.15.14)

## 安装 [![NPM version](https://img.shields.io/npm/v/femo.svg?style=flat)](https://www.npmjs.com/package/femo)

```bash
npm i femo
# 或者
yarn add femo
```

需要 React 16.8 及以上版本，目前在 React 17、18、19 下进行自动化测试。

> ⚠️ 在服务端渲染（SSR）中使用 femo 前，请先阅读<a href="#ssr">服务端渲染</a>：组件外的 model 会被所有请求共享。

---
## 在react中使用

方式一：先声明定义model，再在组件中使用

```js
// model.js
import { glue } from 'femo';

const student = glue({
  name: '',
  age: 0,
});

export default student;

```

```jsx
// Student组件
import { useModel } from 'femo';
import model from './model';

const Student = (props) => {
  const [student] = useModel(model);
  
  return (
    <section>
      <section>{ student.name }</section>
      <section>{ student.age }</section>
    </section>  
  )
}
export default Student;
```

> 定义在组件外的 model 是全局共享的。在服务端渲染中，它会被所有用户的请求共享，用户自己的数据请使用方式二，详见<a href="#ssr">服务端渲染</a>。

方式二：直接在组件中声明定义并使用

```jsx
// Student组件
import { useModel } from 'femo';

const Student = (props) => {
  const [student, model] = useModel({
    name: '',
    age: 0,
  });
  
  return (
    <section>
      <section>{ student.name }</section>
      <section>{ student.age }</section>
    </section>  
  )
}
export default Student;
```

## 脱离react使用

脱离react后，就不能使用react hooks了

```js
import { glue, subscribe } from 'femo';
const name = glue('初始名字');

const unsubscribe = subscribe([name], (nameData) => { console.log(nameData) });
// 订阅时会立即执行一次，打印 初始名字
name('张胜男');
// 打印 张胜男

// 取消监听。调用返回的函数即可
unsubscribe();
```

## 核心

数据之间轻耦合，数据本身具有完备的处理能力。

## API

### 核心函数

- <a href="#glue">glue</a>
- <a href="#subscribe">subscribe</a>
- <a href="#genRaceQueue">genRaceQueue</a>
- <a href="#genRegister">genRegister</a>
- <a href="#clearSuspenseError">clearSuspenseError</a>


### <span id="glue">glue</span>

> 定义数据节点

#### 数据节点定义：
```js
import { glue } from 'femo';

const name = glue('初始名字');

```
节点数据可以是任意类型。一旦定义，节点的数据类型就确定了，后续不能改变。数据类型不变性只是用了typescript的类型做约束，请遵守这一约束，让数据更清晰和可预测。

如果初始值是函数，需要作为第二个参数传入，否则会被当作 reducer：
```js
const formatter = glue(null, (value) => `${value}`);
```

#### 数据更新：
```js
  name('张三');
```

#### 数据获取
```js
  name(); // 张三
```

#### 不同的入参更新数据

同步函数
```js
  name((state, data) => {
    return '李四';
  });
```

异步函数
```js
  name(async (state, data) => {
    return '王二';
  });
```
当入参是异步函数或者 promise 的时候，数据节点会异步地去更新数据，并返回 promise。

> ⚠️ 直接调用节点进行的异步更新<strong>不处理竞争</strong>：谁后完成，就以谁的数据为准，先发出的请求如果后返回，会覆盖新的数据。需要竞争保护时，请使用 <a href="#race">race</a>。

### <span id="subscribe">subscribe</span>
> 订阅数据节点

数据节点被订阅过后，其数据的变化会通知到订阅的回调函数里面。
```js
import { glue, subscribe } from 'femo';

const name = glue('初始名字');

const unsubscribe = subscribe([name], (nameData) => { console.log(nameData) });
// 订阅时会立即执行一次，打印 初始名字
name('张胜男');
// 打印 张胜男

// 取消监听。调用返回的函数即可
unsubscribe();
```

如果不需要在订阅时立即执行，第三个参数传入 false：
```js
subscribe([name], (nameData) => { console.log(nameData) }, false);
```

### <span id="genRaceQueue">genRaceQueue</span>
> 数据节点更新出现竞争时，需要确保当前的数据正确。

什么是竞争？

常见的，先后发送了两个请求p1和p2，p1和p2都有各自的异步回调处理逻辑。一般情况下，先发出去的请求先回来，后发出去的请求后回来。 这种情况下异步回调的处理逻辑的先后顺序是符合预期的。

但存在另外的情况，p1请求先发送后返回，p2请求后发送先返回。那么异步回调的处理顺序就不再是 p1的异步回调 => p2的异步回调，而是 p2的异步回调 => p1的异步回调。这种执行顺序显然是不符合预期的，会导致问题。

genRaceQueue就是解决这种数据可能不一致的问题的。

```js
import { genRaceQueue } from 'femo';
// 首先创建一个异步队列
const raceQueue = genRaceQueue();

// 然后将会出现竞争的异步promise放到同一个异步队列中

// p1请求
raceQueue.push(someModel(params, async (state, data) => {
                                      return await fetchRemote(data);
                                    }));
// p2请求
raceQueue.push(someModel(async (state, data) => { return await fetchRemote() }));

```
<strong>数据节点自身也提供了处理竞争的方法<a href="#race">race</a>。很多时候可以通过<a href="#race">race</a>方法来简化上面<a href="#genRaceQueue">genRaceQueue</a>的使用。</strong>


### <span id="genRegister">genRegister</span>
> 生成模型注册/消费工具。主要是用于解耦直接 import 模型。

```typescript
import { FemoModel, genRegister, glue } from 'femo';

interface GlobalModel {
  name: FemoModel<string>;
  age: FemoModel<number>;
  family: FemoModel<{ count: number }>
}
const { register, unregister, pick, useRegister, usePick } = genRegister<GlobalModel>();

const name = glue('小明');
const age = glue(0);
const family = glue({
  count: 3,
});

register('name', name);
register('age', age);
register('family', family);

const nameModel = pick('name');
const ageModel = pick('age');
const familyModel = pick('family');

unregister('name');
unregister('age', age);
unregister('family');

// name === nameModel -> true
// age === ageModel -> true
// family === familyModel -> true

// react hook
useRegister('name', name);
useRegister('age', age);
useRegister('family', family);

const nameModel_1 = usePick('name');
const ageModel_1 = usePick('age');
const familyModel_1 = usePick('family');

// name === nameModel_1 -> true
// age === ageModel_1 -> true
// family === familyModel_1 -> true


// 方法详细说明
/**
 * register 注册 key/model，无返回
 * pick 获取 key 对应的 model
 * unregister 注销 key ；如果传入了 model，则需要 key 和 model 都匹配才会注销
 * useRegister 注册 key/model 的 hook，无返回。如果传入的 key 或者 model 发生变化，会先注销之前的 key，然后再注册 key；组件卸载时会注销 key
 * usePick 获取 key 对应的 model 的 hook
 */

```



### <span id="clearSuspenseError">clearSuspenseError</span>

清除 suspense.key 失败的结果。在错误边界中重试之前调用，重新渲染时会马上重新请求：

```js
import { clearSuspenseError } from 'femo';

clearSuspenseError('user-1');
```

- 参数和 suspense.key 相同。错误边界中有多个 key 时，需要逐个调用
- 只清除失败的结果。正在进行的请求不会重复发起，成功的数据也不会清除
- 只负责清除，不会让组件重新渲染。需要在调用之后，再让错误边界恢复
- 在点击等事件中调用，不要在渲染时或者定时器中调用：同一个 Suspense 中的组件互相等待时，反复清除会不停地重新请求

### 节点方法

- <a href="#watch">watch（原来的relyOn）</a>
- <a href="#onChange">onChange</a>
- <a href="#onUpdate">onUpdate</a>
- <a href="#silent">silent</a>
- <a href="#race">race</a>
- <a href="#reset">reset</a>
- <a href="#config">config</a>

### <span id="watch">watch</span>
> 声明节点的依赖，并注册回调

适用的场景：多个数据节点的变化都可引起一个数据节点更新，多对一的关系。

```javascript
const demo1 = glue(null);
const demo2 = glue(null);
const demo3 = glue(null);
const demo = glue(null);
const unsubscribe = demo.watch([demo1, demo2, demo3], (data, state) => {
  // data[0] 为 demo1的值
  // data[1] 为 demo2的值
  // data[2] 为 demo3的值
  // state 为 demo的值
  // 需要返回demo的最新值
  const newState = { ...state };
  return newState;
});
// 解除依赖
unsubscribe();
```

定义节点之间的单向依赖关系。

model.watch(models, callback)
入参返回如下：

| 入参           | 含义                                                                                |
|:-------------|:----------------------------------------------------------------------------------|
| models(必填)   | 模型数组，定义依赖的模型。放置的顺序会直接影响取值顺序                                                       |
| callback(必填) | 回调函数，形如(data, state) => state。data是模型值的数组，与模型数组一一对应。state 是当前模型的值。回调函数需要返回当前模型的新值 |

watch处理数据依赖更新是单向的。通常情况下适合处理结构上没有嵌套的彼此独立的模型。

如果两个节点互相依赖，更新会在循环处终止，不会无限执行（见<a href="#loop">循环依赖</a>），比如：

```javascript
const a = glue('');
const b = glue('');
a.watch([b], ([bValue], state) => `a:${bValue}`);
b.watch([a], ([aValue], state) => `b:${aValue}`);

a('1');
// a() -> '1'，b() -> 'b:1'
// b 的变化不会再引起 a 更新
```

#### 依赖需要一起更新时，合成一个节点

每次更新节点都会立即执行回调。连续更新多个依赖时，回调会执行多次，前面几次拿到的是新旧混杂的数据：

```javascript
const keyword = glue('');
const page = glue(1);
const list = glue([]);
list.watch([keyword, page], ([k, p]) => fetchList(k, p));

// 当前是第 3 页，更换关键词并回到第 1 页，会请求两次
keyword('手机'); // 手机，第 3 页
page(1); // 手机，第 1 页
```

除了多一次请求，如果第一次请求更晚返回，还会覆盖正确的结果。

总是一起更新的数据，建议放在一个节点中，只更新一次：

```javascript
const query = glue({ keyword: '', page: 1 });
const list = glue([]);
list.watch([query], ([q]) => fetchList(q.keyword, q.page));

query({ keyword: '手机', page: 1 }); // 只请求一次
query((state) => ({ ...state, page: 2 })); // 只更新其中一项
```

watch 不处理竞争。如果上一次请求还没有返回就可能再次更新（比如快速翻页），仍然可能被旧的结果覆盖，可以改用 <a href="#onChange">onChange</a> 和 <a href="#race">race</a>：

```javascript
import { isRaceError } from 'femo';

query.onChange((q) => {
  list.race(fetchList(q.keyword, q.page)).catch((err) => {
    if (isRaceError(err)) return; // 被后面的请求取代
    // 处理请求失败
  });
});
```

### <span id="onChange">onChange</span>

节点数据发生变化时会执行通过该方法传入的回调函数

| 入参 | 含义 |
| :---- | :---- |
| callback函数(必填) | 节点数据发生变化时会执行的回调 |

```javascript
const model = glue('');
const unsubscribe = model.onChange((state) => {
  console.log(state)
});
// 解除变化监听
unsubscribe();

```

这个方法用于需要节点主动向外发布数据的场景。

### <span id="onUpdate">onUpdate</span>

用法和 <a href="#onChange">onChange</a> 一样。区别是只要执行了更新就会触发回调，不管数据有没有变化。

```javascript
const model = glue(1);
const unsubscribe = model.onUpdate((state) => {
  console.log(state)
});
model(1); // 数据没有变化，onUpdate 会触发，onChange 不会
unsubscribe();
```

### <span id="silent">silent</span>
> 静默地更新数据节点的内容

该方法和直接使用节点更新内容一样，只是不会进行数据更新的广播，订阅了该数据的回调函数或者组件不会在此次更新中被执行或者重新渲染。
在需要优化组件渲染频率的时候可以考虑使用它。

### <span id="race">race</span>
> 处理数据节点更新出现的竞争问题

简化上面<a href="#genRaceQueue">genRaceQueue</a>的例子
```js
// p1请求
someModel.race(params, async (state, data) => {
  return await fetchRemote(data);
});
// p2请求
someModel.race(async (state, data) => { return await fetchRemote() })
```

p2 发出后，p1 就失效了：p1 的结果不会更新数据，它返回的 promise 会 reject。可以用 isRaceError 区分是被竞争掉了，还是请求真的失败了：
```js
import { isRaceError } from 'femo';

someModel.race(fetchRemote()).catch((err) => {
  if (isRaceError(err)) return; // 被后面的更新取代，通常可以忽略
  // 处理请求失败
});
```

不同更新方式之间的竞争关系：

| 更新方式 | 是否处理竞争 |
| :---- | :---- |
| model.race(...) | 是。传入同步数据，也会让之前未完成的 race 失效 |
| useModel 自动执行的 service、返回的 service、useLocalService 返回的 localService | 是，内部使用的就是 race |
| model(...)、model.silent(...) | 否。不会让之前未完成的 race 失效，自己也不会被 race 取代 |

所以同一个节点如果需要竞争保护，所有更新都应该使用 race。只有一种例外：使用 <a href="#config">merge</a> 策略时，在请求期间更新其他字段，需要使用 model(...)，否则会取代请求，丢失它返回的数据。

多个组件通过 useModel 更新同一个节点时，先发起的更新会被后发起的取代。被取代的组件状态如下：

| 取代它的更新 | 被取代的组件的状态 |
| :---- | :---- |
| 其他组件的异步更新 | 保持 loading，直到取代它的更新结束。成功时 successful 为 true；失败时 successful 为 false，不带 error，错误只出现在发起更新的组件中 |
| 其他组件的同步更新 | 立即结束 loading，successful 为 false |
| 组件外直接调用的 model.race | 自己的更新结束时结束 loading，successful 为 false |

取代它的组件被卸载时，仍然会等到更新结束。useLocalService 的 bubble 为 false 时，localService 发起的更新不影响 useModel 的状态，和直接调用 model.race 相同。

#### 取消被取代的请求
请求被取代后，femo 会丢弃它的结果，但是网络请求仍然会继续。一般不需要处理。如果请求很慢，或者响应很大，可以自己用 AbortController 取消：
```js
const List = ({ page }) => {
  const lastRequest = useRef(null);

  const [list] = useModel(listModel, async () => {
    // 取消这个组件的上一个请求
    lastRequest.current?.abort();
    const controller = new AbortController();
    lastRequest.current = controller;

    const res = await fetch(`/api/list?page=${page}`, { signal: controller.signal });
    return res.json();
  }, [page]);

  // ...
};
```

取消后马上发出了新的请求，所以旧请求会被当作被取代处理：error 不会有值，loading 保持到新的请求结束。通过返回的 service 发起的请求也一样。组件外的 model.race 也可以这样写，把 AbortController 保存在变量中就行。

多个地方共用同一个请求，或者缓存了请求的 promise 时，不要取消：取消后，其他地方也拿不到数据。

### <span id="reset">reset</span>
> 将节点数据恢复成初始值

```js
const name = glue('初始名字');
name('张三');
name.reset();
name(); // 初始名字
```

### <span id="config">config</span>
> 节点配置方法

```js
someModel.config({
  updatePolicy: 'merge', // 数据更新策略：merge 表示合并，replace 表示替换，默认为 replace
})
```

策略只决定怎样更新数据：replace 用新数据替换当前数据；merge 把新数据浅合并到当前数据（只对普通对象生效，其他数据仍然是替换）。

竞争规则和策略无关，race 都只保留最后一个，包括传入同步数据的 race。所以 merge 只能保留已经更新的数据，不能让多个 race 同时生效：

```js
someModel.race(fetchList()); // 被后面的 race 取代，返回的 { list } 不会合并
someModel.race(fetchUser());
```

需要同时加载多份数据时：
- 合成一个 race：`someModel.race(async () => { const [list, user] = await Promise.all([fetchList(), fetchUser()]); return { list, user }; })`。其中一个失败时全部没有数据，需要保留成功的，用 Promise.allSettled
- 多个组件各自用 useModel 加载：拆成多个节点，需要合在一起时用 <a href="#useDerivedState">useDerivedState</a>
- 不需要处理竞争：使用 someModel(fetchList())。先发出的如果后返回，会覆盖新的数据；直接调用时也不会改变组件的 loading

开发模式下，被取代的请求返回了其他字段时，会在控制台提示，每个节点提示一次。


## 搭配React

### <span id="react-hook">react hook</span>

- <a href="#useModel">useModel</a>
- <a href="#useDerivedState">useDerivedState</a>
- <a href="#useDerivedModel">useDerivedModel</a>
- <a href="#useBatchDerivedModel">useBatchDerivedModel</a>
- <a href="#useDerivedStateWithModel">useDerivedStateWithModel</a>
- <a href="#useUpdateEffect">useUpdateEffect</a>
- <a href="#useLocalService">useLocalService</a>

从 3.x 升级时，移除的 API 和替代写法见 [CHANGELOG](https://github.com/ZhouYK/femo/blob/master/CHANGELOG.md) 中 4.0.0 的迁移说明。


## <span id="useModel">useModel</span>
> 自定义hook，用于消费节点数据

用react hook的方式订阅并获取数据节点的内容

const [state, stateModelWithStatus, { service, loading, successful, error }] = useModel(state, service, deps, options);

| 入参                                 | 含义                                                                               |
|:-----------------------------------|:---------------------------------------------------------------------------------|
| state(必传)                          | glue定义的模型 或者 S / () => S                                                        |
| service(可选)                        | 形如: (state: S, params?: any, index?: number[]) => S \ Promise\<S>                |
| deps(可选)                           | 依赖数组，如有变化会去执行service更新model数据                                                    |        
| <a href="#options">options(可选)</a> | 一些配置                                                                             |

| 返回                   | 含义                                                                                                                                                                                                                                                                                                                                                                                               |
|:---------------------|:-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| state                | 数据                                                                                                                                                                                                                                                                                                                                                                                               |
| stateModelWithStatus | 数据模型，和入参的 model 不一样，stateModelWithStatus 绑定了 loading、successful、error 等状态，即 stateModelWithStatus 进行异步更新时会改变这些状态                                                                                                                                                                                                                                                                                  |
| status               | 形如 { service, loading, successful, error }。loading、successful、error 都是异步更新的状态；这里的 service 和 入参 service 在主要功能上是等效的，返回的 service 底层也是调用了入参 service。<br/> 二者的区别在于：<br/> 1. 返回的 service 入参最多只有一个，并且和作为入参的 service 的第二个参数等同（等同的意思是：二者是同一个，并且该参数最终可使用的地方是在作为入参的 service 里面）；<br/> 2. 返回的 service 和 state 以及 loading、successful、error 等状态进行了绑定，返回的 service 进行调用会影响到这些状态（异步更新时会依次变化；同步更新时 loading、successful 会重置为 false，error 会被清空） |

```typescript

interface List {
  page: number;
  size: number;
  total: number;
  list: any[];
}
// 定义一个节点
const listModel = glue<List>({ page: 1, size: 20, total: 0, list: [] });

const [query] = useState({
  pageIndex: 1,
  pageSize: 20,
});

const getList = (state, params, index) => {
  console.log('state', state);
  console.log('params', params);
  console.log('index', index);
  // 除了query作为入参来源，还可进行手动传入入参 params
  // 整合 query 和 params 可以根据场景来，这里做了简单的覆盖合并
  return get('/api/list', {
    ...query,
    ...params,
  }).then((res) => res.data);
};

// 监听 query 变化更新 listData
const [listData, listModelWithStatus, { service, loading, successful, error }] = useModel(listModel, getList, [query], {
  suspense: {
    key: 'list',
  },
});

// 需要手动触发更新 listData
const onClick = () => {
  service({
    pageIndex: 2
  })
}

```

## 处理衍生数据

### 比较逻辑由hook处理，类似useEffect
### <span id="useDerivedState">useDerivedState</span>
> 生成衍生数据，并返回model。区别于 useDerivedModel、useBatchDerivedModel，其依赖是个数组，处理更像useEffect

依赖中可以有model，会监听model的变化。

useDerivedState(initState, callback, deps)
或者
useDerivedState(callback, deps) // 此时callback充当initState，并且承担依赖变化更新model的职责

| 入参        | 含义                                        |
|:----------|:------------------------------------------|
| initState | S \ () => S                               |
| callback  | (state: S) => S。更新model的函数，还可以充当initState |
| deps      | 依赖数组                                      |
```typescript
const { count } = props;

const [value, valueModelWithStatus, { loading, successful, error }] = useDerivedState(count, (s: number) => count, [count]);

// 其实可以简写为
const [value, valueModelWithStatus, { loading, successful, error }] = useDerivedState((s: number) => count, [count]);

```

### 比较逻辑由用户代码处理，类似类组件中的getDerivedStateFromProps
### <span id="useDerivedModel">useDerivedModel</span>
> 将依据其他数据产生的衍生数据更新到model中去，统一使用model的数据
> 和react组件中[getDerivedStateFromProps](https://reactjs.org/docs/react-component.html#static-getderivedstatefromprops) 功能一致。
> 更具泛用性，不仅限于props，而是一切被依赖的数据都可以通过这个方法来处理衍生数据

useDerivedModel(initState, source, callback)

| 入参        | 含义                                                                         |
|:----------|:---------------------------------------------------------------------------|
| initState | 初始值，形如: S \ () => S                                                        |
| source    | 衍生来源                                                                       |
| callback  | 形如：(nextSource, prevSource, state: S) => S，根据前后两次记录的衍生来源，结合当前state，更新model |
```javascript

const [value, valueModelWithStatus, {  loading, successful, error }] = useDerivedModel(props.defaultValue ?? 0, props, (nextSource, prevSource, state) => {
  if (nextSource !== prevSource) {
    if ('value' in nextSource) {
      return nextSource.value;
    }
  } 
  return state;
})

```

### <span id="useBatchDerivedModel">useBatchDerivedModel</span>
> useDerivedModel只能处理单一的衍生来源，useBatchDerivedModel则可以处理任意多衍生来源

useBatchDerivedModel(initState, ...derivedSpace)

| 入参           | 含义                                                    |
|:-------------|:------------------------------------------------------|
| initState    | 初始值，形如: S \ () => S                                   |
| derivedSpace | 任意多个 { source, callback }，会按顺序执行，前一个的结果会作为后一个的 state |

callback 形如：(nextSource, prevSource, state, previousStatus) => S。前三个参数和 useDerivedModel 一致；previousStatus 是前一个来源的信息 { source, prev, stateChanged }，其中 stateChanged 表示前一个 callback 有没有改变 state。第一个 callback 没有 previousStatus。

```javascript
const [value, valueModelWithStatus] = useBatchDerivedModel(0, {
  source: props.value,
  callback: (nextSource, prevSource, state) => (nextSource !== prevSource ? nextSource : state),
}, {
  source: props.max,
  // 这里的 state 是上一个 callback 的结果
  callback: (nextSource, prevSource, state) => Math.min(state, nextSource),
});
```

### <span id="useDerivedStateWithModel">useDerivedStateWithModel</span>
> 和 useDerivedState 类似，区别是使用外部传入的 model，而不是在内部生成

const [state] = useDerivedStateWithModel(model, callback, deps, callWhenInitial);

callWhenInitial 默认为 true，表示首次渲染时就执行 callback；设置为 false，则只在 deps 变化后执行。

```javascript
const total = glue(0);

const Cart = ({ price, count }) => {
  const [value] = useDerivedStateWithModel(total, () => price * count, [price, count]);
  return <span>{ value }</span>;
};
```

### <span id="useUpdateEffect">useUpdateEffect</span>
> ⚠️ 首次挂载并不会执行 callback，首次之后如果 deps 变了就会执行。<br/>
> callback 是在组件渲染过程中同步执行的，这一点和 useEffect 不同；callback 的返回值会被忽略，不支持返回清理函数。

useUpdateEffect(callback, deps);

```typescript
// 如果传入的是空数组依赖，则 callback 永远不会执行
useUpdateEffect(() => {
  console.log('1');
}, []);

const [count, updateCount] = useState(0);

// 组件首次挂载时并不会执行 callback
// 首次挂载后，后续 count 变化会引起 callback 执行
useUpdateEffect(() => {
  console.log(count);
}, [count]);


```

### <span id="useLocalService">useLocalService</span>
> 对 useModel 返回的 service 进行本地封装（本地是指以组件为单位）

进行本地封装的目的是：拥有本地的异步状态 loading、successful，数据和请求还是共享的。因为有时我们需要一个请求在多个地方发送，并且这多个地方数据也是共享同一份，但是这些地方又有自己的loading等状态。

const [localService, { loading, successful }] = useLocalService(service, { bubble: false });

| 入参          | 含义                                                                                                                                                                                                  |
|:------------|:----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| service（必选） | 由 useModel 返回的 service |
| options（可选） | 形如 { bubble: boolean }，目前就一个属性 bubble。bubble 为 false(默认值) 表示只在当前组件产生异步状态的变化（loading、successful）；bubble 为 true，则表示除了当前组件的异步状态变化之外，传入的 service 所在的 useModel 的异步状态也会同步变化 |

| 返回           | 含义                                                      |
|:-------------|:--------------------------------------------------------|
| localService | 对入参 service 进行了一层包装。localService 的入参和返回都和传入的 service 一致 |
| status       | 形如 { loading, successful }。目前不包含 error，需要错误信息时可以从 localService 返回的 promise 中获取 |

```tsx
const LoadMore = (props) => {
  const { service } = props;
  
  const [localService, { loading }] = useLocalService(service);
  
  const onClick = () => {
    localService();
  }
  return (
    // 这里点击过后，当前组件的 loading 会变化，组件 List 的不会
    // 列表数据的更新还是在组件 List 中 
    <Button onClick={onClick} loading={loading}>点击加载更多</Button>
  )
}


const List = () => {
  const [query] = useState({
    pageIndex: 1,
    pageSize: 20,
  });

  const getList = (state, params, index) => {
    console.log('state', state);
    console.log('params', params);
    console.log('index', index);
    // 除了query作为入参来源，还可进行手动传入入参 params
    // 整合 query 和 params 可以根据场景来，这里做了简单的覆盖合并
    return get('/api/list', {
      ...query,
      ...params,
    }).then((res) => res.data);
  };

  // 监听 query 变化更新 listData
  const [listData, listModelWithStatus, { service, loading, successful, error }] = useModel({
    page: 1,
    size: 20,
    list: [],
  }, getList, [query], {
    suspense: {
      key: 'list',
    }
  });
  return (
    <section>
      <Table dataSource={listData.list} />
      <LoadMore service={service} />
    </section>
  )
}

```

### <span id="HOC">HOC</span>

- <a href="#Inject">Inject</a>
- <a href="#SuspenseProvider">SuspenseProvider</a>

### <span id="Inject">Inject</span>

Inject会向组件注入一些属性：

| 属性名 | 含义 |
| :----  | :----  |
| suspenseKeys | 一组唯一的key。类型为string[]。用于<a href="#options">options</a>中的 suspense.key，保证 key 的唯一性。 |

```jsx
import { Suspense } from 'react';
import { Inject, useModel } from 'femo';

const Content = ({ suspenseKey }) => {
  const [list] = useModel([], getList, [], {
    suspense: { key: suspenseKey },
  });
  return <Table dataSource={list} />;
};

// Suspense 需要放在 Inject 包裹的组件里面
const List = ({ suspenseKeys }) => (
  <Suspense fallback="加载中">
    <Content suspenseKey={suspenseKeys[0]} />
  </Suspense>
);

// 参数是需要的 key 的数量，默认为 1
export default Inject(List)(1);
```

> ⚠️ 不要把 Suspense 放在 Inject 包裹的组件外面。React 18/19 中，首次加载被挂起时会丢弃组件的状态，每次重试都会生成新的 key，导致不停地发起请求。

### <span id="SuspenseProvider">SuspenseProvider</span>

在服务端渲染中使用 suspense.key 时，为每个请求提供单独的 suspense 缓存，避免不同的请求串用数据。需要放在 Suspense 外层，并且每个请求渲染一个：

```jsx
import { Suspense } from 'react';
import { SuspenseProvider } from 'femo';

const App = () => (
  <SuspenseProvider>
    <Suspense fallback="加载中">
      <List />
    </Suspense>
  </SuspenseProvider>
);
```

- <strong>只隔离 suspense 的缓存，不隔离组件外的 model</strong>，后者仍然会被所有请求共享，详见<a href="#ssr">服务端渲染</a>
- 服务端没有使用 SuspenseProvider 时，使用 suspense.key 发起异步请求会报错。如果外层有 Suspense，服务端会输出 fallback，由浏览器重新加载
- 不支持 React 17 的服务端渲染（React 17 的服务端渲染不支持 Suspense），也不会报错，请不要使用
- 服务端存在全局的 window 时（比如使用了 jsdom 或者 polyfill），会被当成浏览器，不会隔离，也不会报错。如果同时有全局的 document，先后到达的请求也可能使用同一份缓存，不同用户的数据会串用，不要在这种环境中使用 suspense.key
- 不能直接在 React Server Components 中渲染，需要放在标记了 'use client' 的文件中
- Inject 自带 SuspenseProvider，使用 Inject 生成的 key 时不需要再添加
- 在浏览器中不起作用，可以保留

## 补充说明

### <span id="options">options</span>

#### suspense
```typescript
export interface SuspenseOptions {
  key: string; // 唯一。只能随请求参数变动，否则会有意外
}
```

请求用到的参数（比如用户 id）需要<strong>同时放到 key 和依赖中</strong>：

```js
// ✅
useModel(null, () => getUser(id), [id], { suspense: { key: `user-${id}` } });
```

- 都不放：组件在加载过程中离开页面后，结果会留在缓存中，之后 key 和依赖都相同的组件会直接使用它，不会重新请求
- 不同的请求使用相同的 key 和依赖：同时加载时，会显示同一份数据
- 只放到依赖中：同一个页面上有多个 key 相同、依赖不同的组件时，会不停地发起请求
- 只放到 key 中：参数变化后不会重新请求

<span id="persist"></span>

只有首次加载会使用 suspense。组件挂载后，依赖变化时会重新请求，但是不会再挂起：返回之前 `loading` 为 true，数据仍然是上一次的。参数会变化时，推荐直接使用 loading，不需要传入 suspense：

```jsx
const User = ({ id }) => {
  const [user, , { loading, error, service }] = useModel(null, () => getUser(id), [id]);
  // 切换期间和请求失败后，user 仍然是上一个参数的数据，所以要先判断 loading 和 error
  if (loading) return <div>加载中</div>;
  if (error) return <button onClick={() => service()}>加载失败，重试</button>;
  return <div>{user.name}</div>;
};
```

- 每个组件都会自己发出请求，不会像使用相同 suspense.key 的组件那样，在首次加载时共用一个请求。多个组件需要同一份数据时，把数据保存在组件外的 model 中，只在一个组件中加载，其他组件用 useModel(model) 读取
- 服务端渲染只会输出“加载中”，数据由浏览器重新请求。需要在服务端输出数据时，使用下面的写法，并添加 <a href="#SuspenseProvider">SuspenseProvider</a>

如果参数变化时也要使用 suspense，可以用 React 的 key 重新挂载组件（代替 4.0 中移除的 `suspense.persist`）：

```jsx
const User = ({ id }) => {
  const [user] = useModel(null, () => getUser(id), [id], { suspense: { key: `user-${id}` } });
  // 请求失败时没有数据
  if (!user) throw new Error('加载失败');
  return <div>{user.name}</div>;
};

// 错误边界 Boundary 的代码见下面的“请求失败时重试”
const UserCard = ({ id }) => (
  <Suspense fallback="加载中">
    <Boundary key={id} onRetry={() => clearSuspenseError(`user-${id}`)}>
      <User id={id} />
    </Boundary>
  </Suspense>
);
```

- 请求失败时，`user` 是初始值 null，不会保留上一个参数的数据。没有错误边界时，组件报错会让整个页面变成空白，所以需要添加，见<a href="#suspense-retry">请求失败时重试</a>
- React 的 key 要写在错误边界上，它和里面的组件会一起重新挂载。只写在 User 上时，失败后切换到其他参数，仍然会停在“重试”
- 每次切换都会重新请求，并且显示离它最近的 Suspense 的 fallback，所以要在外面就近添加 Suspense。在 React 18、19 中，把切换放到 startTransition 中，可以在加载时保留旧的内容
- 组件内部的状态会重置，需要保留的状态放到外层组件中
- 数据保存在组件外的 model 时，<strong>不同的参数不要使用同一个 model</strong>，否则快速切换参数后，可能会一直显示另一个参数的数据。需要每个参数使用一个 model：

```js
const userModels = new Map();
const getUserModel = (id) => {
  if (!userModels.has(id)) userModels.set(id, glue(null));
  return userModels.get(id);
};

// 已经有数据时直接返回，不会重新请求，也不会挂起
useModel(getUserModel(id), (state) => state ?? getUser(id), [id], { suspense: { key: `user-${id}` } });
```

这些 model 会一直保留，参数很多时需要自己清理。不要在服务端渲染时这样使用，不同用户的请求会共用这些 model。在 React 17 中不要对组件外的 model 使用 suspense，见<a href="#suspense-react17">下面的说明</a>。

请求失败时，需要在 service 中抛出错误。如果请求成功了，但是组件因为返回的数据报错，马上在错误边界中重试，可能仍然使用这份数据，不会重新请求：

```js
// ❌ 返回了 { code: 500 }，组件渲染时才报错
const getUser = () => fetch('/user').then((res) => res.json());

// ✅
const getUser = async () => {
  const res = await fetch('/user');
  if (!res.ok) throw new Error('加载失败');
  return res.json();
};
```

<span id="suspense-retry"></span>

**请求失败时重试**

首次请求失败后，如果调用 `useModel` 的组件自身因为没有数据而抛错，失败结果通常只保留约 100 毫秒，让 React 完成重试渲染（[#120](https://github.com/ZhouYK/femo/issues/120)）。如果多个组件在同一个 `Suspense` 中互相等待，失败结果可能会保留更久，避免一直重新请求。

如果是子组件抛错、React 同时重试多个独立组件，或者主线程繁忙导致点击先于清理定时器执行，重试时仍可能读到上次的失败结果。需要每次点击都立即重新请求时，在重试前调用 <a href="#clearSuspenseError">clearSuspenseError</a>：

```jsx
import { clearSuspenseError, useModel } from 'femo';

class Boundary extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  retry = () => {
    this.props.onRetry();
    this.setState({ failed: false });
  };

  render() {
    return this.state.failed ? <button onClick={this.retry}>重试</button> : this.props.children;
  }
}

const User = ({ id }) => {
  const [user] = useModel(null, () => getUser(id), [id], { suspense: { key: `user-${id}` } });
  if (!user) throw new Error('加载失败');
  return <div>{user.name}</div>;
};

const UserCard = ({ id }) => (
  <Suspense fallback="加载中">
    <Boundary key={id} onRetry={() => clearSuspenseError(`user-${id}`)}>
      <User id={id} />
    </Boundary>
  </Suspense>
);
```

错误边界放在 Suspense 里面，并且用 React 的 key 重置，这样切换到其他参数时会重新加载。

使用的版本还没有 clearSuspenseError 时，可以把重试次数拼进 key，比如 `user-${id}-${attempt}`，每次重试时加一。重试次数要放在错误边界外面，放在里面时，组件报错后会丢失。

在服务端渲染时使用，需要添加 <a href="#SuspenseProvider">SuspenseProvider</a>。

需要在组件中监听 model 时，在 useEffect 中使用 <a href="#subscribe">subscribe</a>：

```js
const model = glue(0);

// 组件挂载后才订阅，卸载时取消订阅
const Content = () => {
  useEffect(() => subscribe([model], (value) => report(value)), []);
  const [data] = useModel(null, getData, [], { suspense: { key: 'content' } });
  return <div>{data}</div>;
};
```

需要注意：

- 渲染之后、挂载之前的更新不会通知。默认会在挂载时用最新的值执行一次回调，不需要时将第三个参数设为 false
- 回调中用到 props 或 state 时，需要放到 useEffect 的依赖中，否则拿到的是旧值。依赖变化时会重新订阅，默认也会再执行一次回调
- 服务端渲染时不会执行回调

<span id="suspense-react17"></span>

> ⚠️ 在 React 17，以及使用 ReactDOM.render 的 React 18 中，不要在使用组件外 model 的组件中使用 suspense。数据返回之前，如果挂起的组件重新渲染，或者它订阅的 model 有更新，页面可能会无限渲染、失去响应（[#103](https://github.com/ZhouYK/femo/issues/103)）。

父子组件使用同一个 model 时，不需要其他更新，数据返回时就会触发：

```js
const model = glue(null);

// ❌ Page 和 Content 使用同一个 model，Content 用 suspense 加载它
const Content = () => {
  const [data] = useModel(model, getData, [], { suspense: { key: 'content' } });
  return <div>{data}</div>;
};

const Page = () => {
  const [data] = useModel(model);
  return (
    <div>
      {data}
      <Suspense fallback="加载中">
        <Content />
      </Suspense>
    </div>
  );
};
```

可以选择下面任意一种办法：

- 升级到 React 18 及以上版本，并使用 createRoot 渲染，上面的写法可以正常工作
- 不能升级时，不使用 suspense，用 loading 展示加载状态：

```js
// ✅
const Content = () => {
  const [data, , { loading }] = useModel(model, getData, []);
  return loading ? '加载中' : <div>{data}</div>;
};
```

使用 loading 时，建议同一个 model 只在一个组件中加载，其他组件用 useModel(model) 读取。在 3.4.0 及之前的版本中，如果多个组件同时加载同一个 model，先发起的组件会一直显示加载中。

用 unstable_batchedUpdates 包住更新不能可靠地避免这个问题。

#### onChange

形如 (nextState, prevState) => void 

当数据发生变更时向外发布信息。

#### onUpdate

形如 (nextState, prevState) => void

不管数据有没有变更（nextState 和 prevState 可能一样），只要执行了更新动作都会触发。


#### control

> FemoModel<{ loading: boolean; successful: boolean; error?: any; key?: string; data?: any; }>


必须是由glue定义的model。用来控制 useModel 返回的status，以及在首次组件渲染禁止调用service。

其中key是control的标识，消费control的业务代码可以根据key值来决定是否使用control的数据和状态。

需要说明的是：如果传入了control model，组件首次渲染时不会调用service；control model会一直控制useModel返回的status，直到出现下面任意一种更新：
- 执行了 service（不管返回的是同步还是异步数据，包括 deps 变化引起的自动执行）
- 调用了 stateModelWithStatus.race
- 调用 stateModelWithStatus 进行了异步更新

调用 stateModelWithStatus 进行同步更新，不会解除 control model 的控制。

#### autoLoad
bool 类型，默认为 true；如果设置为 false，service 不会自动执行

```typescript
const [state] = useModel(initState, service, deps, {
  autoLoad: false,
})
```

### <span id="loop">循环依赖</span>

一旦发现在模型的调用链中出现了循环，会在那个点终止，在代码层面表现为直接返回。终止点不会执行更新逻辑，终止以前的调用不受影响。
模型在异步回调函数中的每一次调用都会被视为一次调用链的起始。也就是在说异步回调进行模型调用更新，不会记录之前的调用栈。

### <span id="ssr">服务端渲染（SSR）</span>

hook 会在渲染时订阅 model，服务端渲染没有卸载，所以没有挂载的订阅会在约 10 秒后自动解除，不会一直残留（3.3.3 及更早的版本每次渲染都会残留，造成内存泄漏）。如果请求超过 10 秒才完成，对应的 onChange、onUpdate 不会执行。

#### 用户的数据不要放在组件外的 model 中

定义在组件外的 model 是全局共享的，在服务端会被所有用户的请求共享。只用它存放所有用户都一样的数据，用户自己的数据需要在组件中生成 model：

```jsx
// ❌ 所有用户共用一个 model，可能会显示其他用户的数据
const userModel = glue({}, { updatePolicy: 'merge' });
const User = () => {
  const [user] = useModel(userModel, getUser);
};

// ✅ 每次渲染都是新的 model
const User = () => {
  const [user] = useModel({}, getUser);
};
```

service 中也不要对组件外的 model 使用 race：不同用户的请求会互相竞争，被竞争掉的请求没有数据。使用 suspense.key 时会报错，由浏览器重新加载。

#### 其他

- 使用 suspense.key 时，需要添加 <a href="#SuspenseProvider">SuspenseProvider</a>，否则会报错（3.3.4 及更早的版本中，不同的请求可能会串用数据）
- 服务端的数据不会传给浏览器，水合时会重新请求
- genRegister 返回的 useRegister 会在渲染时注册 model，服务端不会自动注销

## 类型支持

⚡️强烈建议使用typescript

