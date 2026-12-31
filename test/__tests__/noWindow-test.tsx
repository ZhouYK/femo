/**
 * @jest-environment node
 */
import { JSDOM } from 'jsdom';
import * as React from 'react';
// 加载时还没有 window，但是之后会提交组件，和 Ink、react-test-renderer 的情况一致
import {
  FemoModel, glue, useDerivedModel, useDerivedState, subscribe, useDerivedStateWithModel, useModel, SuspenseProvider,
} from '../../src';
import { pendingSet, serverReleaseConfig } from '../../src/core/serverRelease';
import unsubscribe, { callbackToModelsMap } from '../../src/core/unsubscribe';

// 比用例中等待的时间短，确认挂载后的订阅不会被解除
serverReleaseConfig.timeout = 20;
const wait = (time = 50) => new Promise((resolve) => { setTimeout(resolve, time); });

describe('commit without window', () => {
  let mount: (element: React.ReactElement) => { container: any; unmount: () => void };
  const mounted = new Set<() => void>();

  beforeAll(() => {
    const { window } = new JSDOM('');
    const names = ['window', 'document', 'navigator', 'Node', 'Event', 'HTMLElement', 'HTMLIFrameElement'];
    names.forEach((name) => {
      Object.defineProperty(global, name, { value: name === 'window' ? window : (window as any)[name], configurable: true });
    });
    /* eslint-disable global-require */
    const ReactDOM = require('react-dom');
    const createRoot = ReactDOM.render ? null : require('react-dom/client').createRoot;
    // React 17 的 effect 是异步执行的，用 act 让它在挂载时一起执行
    const run = React.version.startsWith('17.') ? require('react-dom/test-utils').act : (callback: () => void) => callback();
    /* eslint-enable global-require */
    // React 18 的 render 会有废弃的提示
    if (ReactDOM.render) jest.spyOn(console, 'error').mockImplementation(() => undefined);
    // 同步挂载并执行 effect：否则机器繁忙时，可能还没有挂载就到了解除订阅的时间
    mount = (element) => {
      const container = window.document.createElement('div');
      const root = createRoot?.(container);
      const unmount = () => {
        if (!mounted.delete(unmount)) return;
        if (root) root.unmount();
        else ReactDOM.unmountComponentAtNode(container);
      };
      mounted.add(unmount);
      if (root) ReactDOM.flushSync(() => root.render(element));
      else run(() => { ReactDOM.render(element, container); });
      return { container, unmount };
    };
  });
  afterAll(() => { jest.restoreAllMocks(); });
  afterEach(async () => {
    // 用例失败时来不及清理，在这里处理，避免影响后面的用例
    if (mounted.size) {
      mounted.forEach((unmount) => unmount());
      await wait();
      unsubscribe();
    }
    expect(pendingSet.size).toBe(0);
    expect(callbackToModelsMap.size).toBe(0);
  });

  test.each<[string, (model: FemoModel<number>) => any]>([
    ['useModel', (model) => useModel(model)[0]],
    ['useDerivedState', (model) => useDerivedState(() => model(), [model])[0]],
    ['useDerivedStateWithModel', (model) => useDerivedStateWithModel(model, (s) => s, [], false)[0]],
    ['useDerivedModel', (model) => useDerivedModel(0, useModel(model)[0], (source) => source)[0]],
  ])('%s', async (_, useValue) => {
    const model = glue(1);
    const App = () => <>{useValue(model)}</>;
    const { container, unmount } = mount(<App />);
    await wait();
    expect(container.textContent).toBe('1');
    model(2);
    await wait();
    expect(container.textContent).toBe('2');
    unmount();
    await wait();
  });

  test('control', async () => {
    const control = glue<any>({ loading: true, successful: false });
    const App = () => {
      const [state, , { loading }] = useModel(0, undefined, [], { control });
      return <>{`${state}:${loading}`}</>;
    };
    const { container, unmount } = mount(<App />);
    await wait();
    expect(container.textContent).toBe('0:true');
    control({ loading: false, successful: true, data: 1 });
    await wait();
    expect(container.textContent).toBe('1:false');
    unmount();
    await wait();
  });

  test('useDerivedStateWithModel 依赖更新一次只通知一次', async () => {
    const message = glue('m0');
    const list = glue<string[]>([]);
    const App = () => <>{useDerivedStateWithModel<string[]>(list, (prev) => [...prev, message()], [message])[0].join('，')}</>;
    const { container, unmount } = mount(<App />);
    await wait();
    const onUpdate = jest.fn();
    const off = list.onUpdate(onUpdate);
    message('m1');
    await wait();
    message('m2');
    await wait();
    expect(container.textContent).toBe('m0，m1，m2');
    expect(list()).toEqual(['m0', 'm1', 'm2']);
    expect(onUpdate).toBeCalledTimes(2);
    off();
    unmount();
    await wait();
  });

  test('useDerivedStateWithModel 卸载并清空 model 后，马上更新依赖，不会写回', async () => {
    const message = glue('m0');
    const list = glue<string[]>([]);
    const App = () => <>{useDerivedStateWithModel<string[]>(list, (prev) => [...prev, message()], [message])[0].join('，')}</>;
    const { unmount } = mount(<App />);
    await wait();
    expect(list()).toEqual(['m0']);
    unmount();
    list.reset();
    message('m1');
    await wait();
    expect(list()).toEqual([]);
  });

  test('subscribe in useEffect', async () => {
    const model = glue(1);
    const calls: number[] = [];
    const App = () => {
      React.useEffect(() => subscribe([model], (s) => { calls.push(s); }), []);
      return null;
    };
    const { unmount } = mount(<App />);
    await wait();
    model(2);
    expect(calls).toEqual([1, 2]);
    unmount();
    await wait();
    model(3);
    expect(calls).toEqual([1, 2]);
  });

  test('ancestors are notified before descendants', async () => {
    const list = [{ id: 1, name: 'a' }, { id: 2, name: 'b' }];
    const model = glue(list);
    const Item = ({ id }: { id: number }) => <>{(useModel(model)[0].find((item) => item.id === id) as typeof list[0]).name}</>;
    const App = () => <>{useModel(model)[0].map(({ id }) => <Item key={id} id={id} />)}</>;
    const { container, unmount } = mount(<App />);
    await wait();
    expect(container.textContent).toBe('ab');
    model([list[0]]);
    await wait();
    expect(container.textContent).toBe('a');
    unmount();
    await wait();
  });

  test.each<[string, React.FC]>([
    ['without SuspenseProvider', ({ children }) => <>{children}</>],
    ['with SuspenseProvider', ({ children }) => <SuspenseProvider>{children}</SuspenseProvider>],
  ])('suspense %s', async (name, Wrapper) => {
    const service = jest.fn(() => wait(5).then(() => 'a'));
    const Child = () => <>{useModel('', service, [], { suspense: { key: `no-window ${name}` } })[0]}</>;
    // Wrapper 在 Suspense 里面，挂起时会丢弃它的状态
    const { container, unmount } = mount(<React.Suspense fallback="loading"><Wrapper><Child /></Wrapper></React.Suspense>);
    expect(container.textContent).not.toBe('a');
    // React 19 会延迟显示挂起后的内容
    await wait(600);
    expect(container.textContent).toBe('a');
    expect(service).toBeCalledTimes(1);
    unmount();
    await wait();
  });
});
