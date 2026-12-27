import * as React from 'react';
import { flushSync } from 'react-dom';
import { FemoModel } from '../../index';
import {
  glue, useBatchDerivedModel, useDerivedModel, useDerivedState, useDerivedStateToModel, useDerivedStateWithModel, useModel, useSubscribe,
} from '../../src';
import { reclaimConfig, uncommittedSet } from '../../src/core/reclaim';
import { callbackToModelsMap } from '../../src/core/unsubscribe';
import { act, reactMajor, render } from '../utils/react';

const { StrictMode, Suspense } = React;
const { startTransition } = React as any;
const Activity = (React as any).Activity as React.FC<{ mode: 'visible' | 'hidden' }>;
const describeConcurrent = reactMajor >= 18 ? describe : describe.skip;

const later = <T, >(value: T, time: number) => new Promise<T>((resolve) => {
  setTimeout(() => resolve(value), time);
});
const wait = (time: number) => later(undefined, time);
const waitFor = async (predicate: () => boolean) => {
  const deadline = Date.now() + 2000;
  while (!predicate() && Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    await wait(5);
  }
  expect(predicate()).toBe(true);
};

// 可以随时挂起的组件
const genBlocker = () => {
  let promise: Promise<void> | null = null;
  let release: () => void = () => undefined;
  return {
    block: () => {
      promise = new Promise<void>((resolve) => {
        release = () => {
          promise = null;
          resolve();
        };
      });
    },
    release: () => release(),
    Blocker: () => {
      if (promise) throw promise;
      return null;
    },
  };
};

// 占用渲染时间，让 React 在提交前让出线程
const Slow = () => {
  const end = performance.now() + 8;
  while (performance.now() < end);
  return null;
};
const slows = Array.from({ length: 20 }).map((_, i) => <Slow key={`${i + 1}`} />);

// 等待没有提交的订阅被回收
const RECLAIM_TIME = 30;
const waitForReclaim = () => waitFor(() => uncommittedSet.size === 0);
const originTimeout = reclaimConfig.timeout;
beforeAll(() => { reclaimConfig.timeout = RECLAIM_TIME; });
afterAll(() => { reclaimConfig.timeout = originTimeout; });

describe('no subscription left when the render is discarded', () => {
  test('render throws', async () => {
    const model = glue(0);
    const control = glue({ loading: true, successful: false, data: 0 });
    class Boundary extends React.Component<unknown, { failed: boolean }> {
      state = { failed: false };

      static getDerivedStateFromError() {
        return { failed: true };
      }

      render() {
        return this.state.failed ? 'failed' : this.props.children;
      }
    }
    const App = () => {
      useModel(model, undefined, [], { control });
      useDerivedState(() => model(), [model]);
      useSubscribe([model], () => undefined);
      throw new Error('render error');
    };
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    // 开发模式下 React 会把错误抛到 window 上
    const preventDefault = (e: Event) => e.preventDefault();
    window.addEventListener('error', preventDefault);
    const before = callbackToModelsMap.size;
    const { container } = render(<Boundary><App /></Boundary>);
    window.removeEventListener('error', preventDefault);
    spy.mockRestore();
    expect(container.textContent).toBe('failed');
    await waitForReclaim();
    expect(callbackToModelsMap.size).toBe(before);
  });

  test('callback of useDerivedState throws', async () => {
    const model = glue<any>(undefined);
    const before = callbackToModelsMap.size;
    const App = () => {
      try {
        return <>{useDerivedState(() => model().name, [model])[0]}</>;
      } catch (e) {
        return <>failed</>;
      }
    };
    const { container, unmount } = render(<Suspense fallback=""><App /></Suspense>);
    expect(container.textContent).toBe('failed');
    unmount();
    await waitForReclaim();
    expect(callbackToModelsMap.size).toBe(before);
  });

  test('suspended by a promise which never settles', async () => {
    const before = callbackToModelsMap.size;
    const never = new Promise<number>(() => undefined);
    let update: (count: number) => void = () => undefined;
    const Child = () => <>{useModel(0, () => never, [], { suspense: { key: 'never' } })[0]}</>;
    const App = () => {
      const [count, updateCount] = React.useState(0);
      update = updateCount;
      return <Suspense fallback="loading"><Child key="child" />{count}</Suspense>;
    };
    const { container, unmount } = render(<App />);
    for (let i = 1; i < 5; i += 1) {
      act(() => update(i));
    }
    expect(container.textContent).toContain('loading');
    unmount();
    await waitForReclaim();
    expect(callbackToModelsMap.size).toBe(before);
  });
});

describe('updates between render and commit', () => {
  const setup = (Trigger: React.FC<{ model: FemoModel<number> }>) => {
    const model = glue(0);
    const derived = glue(0);
    const App = () => {
      const [state] = useModel(model);
      const [derivedState] = useDerivedState(() => model() * 10, [model]);
      const [derivedStateWithModel] = useDerivedStateWithModel(derived, () => model() * 100, [model]);
      return <>{`${state}/${derivedState}/${derivedStateWithModel}`}</>;
    };
    return { model, derived, app: <><Trigger model={model} /><App /></> };
  };

  test('updated in the layout effect of another component', () => {
    const { derived, app } = setup(({ model }) => {
      React.useLayoutEffect(() => {
        model(1);
        model(2);
      }, []);
      return null;
    });
    const { container } = render(app);
    expect(container.textContent).toBe('2/20/200');
    expect(derived()).toBe(200);
  });

  test('status from control', () => {
    const control = glue({ loading: true, successful: false, data: '' });
    const Trigger = () => {
      React.useLayoutEffect(() => {
        control({ loading: false, successful: true, data: 'data' });
      }, []);
      return null;
    };
    const App = () => {
      const [state, , { loading }] = useModel('init', undefined, [], { control });
      return <>{`${state}:${loading}`}</>;
    };
    const { container } = render(<><Trigger /><App /></>);
    expect(container.textContent).toBe('data:false');
  });

  (reactMajor >= 18 ? test : test.skip)('updated while rendering is interrupted', async () => {
    let show: (visible: boolean) => void = () => undefined;
    let rendered = false;
    const { model, app } = setup(() => {
      rendered = true;
      return null;
    });
    const App = () => {
      const [visible, updateVisible] = React.useState(false);
      show = updateVisible;
      return visible ? <>{app}{slows}</> : null;
    };
    const { container } = render(<App />);
    let renderedText: string | null = null;
    const timer = setInterval(() => {
      if (!rendered) return;
      clearInterval(timer);
      renderedText = container.textContent;
      model(1);
    }, 1);
    startTransition(() => show(true));
    await waitFor(() => container.textContent === '1/10/100');
    // 更新时组件确实还没有提交
    expect(renderedText).toBe('');
  });
});

describe('callbacks of useModel', () => {
  test.each([
    ['sync', <T, >(value: T) => value],
    ['async', <T, >(value: T) => later(value, 5)],
  ])('only respond to the model itself when other models are updated in %s service', async (_name, wrap) => {
    const calls: any[] = [];
    const model = glue(0);
    const other = glue(0);
    const App = () => {
      const [state] = useModel<number>(model, () => {
        other(5);
        return wrap(1);
      }, [], {
        onChange: (...args) => { calls.push(['change', ...args]); },
        onUpdate: (...args) => { calls.push(['update', ...args]); },
      });
      return <>{state}</>;
    };
    const { container } = render(<App />);
    await waitFor(() => container.textContent === '1');
    expect(calls).toEqual([['change', 1, 0], ['update', 1, 0]]);
  });

  test('do not respond to updates from outside, or after unmounted', async () => {
    const onChange = jest.fn();
    const model = glue(0);
    const App = ({ count }: { count: number }) => <>{useModel(model, () => later(count, 10), [count], { onChange })[0]}</>;
    const { container, rerender, unmount } = render(<App count={1} />);
    await waitFor(() => container.textContent === '1');
    act(() => { model(50); });
    expect(container.textContent).toBe('50');
    rerender(<App count={2} />);
    unmount();
    await wait(30);
    expect(model()).toBe(2);
    expect(onChange.mock.calls).toEqual([[1, 0]]);
  });
});

// 17 的 Suspense 不会执行 effect 的 cleanup，也不会丢弃兄弟组件的渲染
describeConcurrent('callbacks with suspense', () => {
  const genCallbacks = () => {
    const calls: any[] = [];
    return {
      calls,
      options: {
        onChange: (s: number) => { calls.push(['change', s]); },
        onUpdate: (s: number) => { calls.push(['update', s]); },
      },
    };
  };

  test('persist: dependencies changed', async () => {
    const { calls, options } = genCallbacks();
    const model = glue(0);
    const Child = ({ count }: { count: number }) => (
      <>{useModel(model, () => later(count, 10), [count], { ...options, suspense: { key: 'persist', persist: true } })[0]}</>
    );
    const App = ({ count }: { count: number }) => <Suspense fallback="loading"><Child count={count} /></Suspense>;
    const { container, rerender } = render(<App count={1} />);
    await waitFor(() => container.textContent === '1');
    calls.splice(0);
    rerender(<App count={2} />);
    expect(container.textContent).toContain('loading');
    await waitFor(() => calls.length > 0 && container.textContent === '2');
    expect(calls).toEqual([['change', 2], ['update', 2]]);
  });

  test.each([
    ['sync', <T, >(value: T) => value],
    ['async', <T, >(value: T) => later(value, 10)],
  ])('%s service while a sibling is suspended again', async (_name, wrap) => {
    const { calls, options } = genCallbacks();
    const { block, release, Blocker } = genBlocker();
    const Child = ({ count }: { count: number }) => <>{useModel<number>(0, () => wrap(count), [count], options)[0]}</>;
    const App = ({ count }: { count: number }) => (
      <Suspense fallback="loading"><Child count={count} /><Blocker /></Suspense>
    );
    const { container, rerender } = render(<App count={1} />);
    await waitFor(() => container.textContent === '1');
    calls.splice(0);
    block();
    rerender(<App count={1} />);
    expect(container.textContent).toContain('loading');
    rerender(<App count={2} />);
    await waitFor(() => calls.length > 0);
    release();
    await waitFor(() => container.textContent === '2');
    expect(calls).toEqual([['change', 2], ['update', 2]]);
  });

  test('request finished before the first commit', async () => {
    const { calls, options } = genCallbacks();
    const { block, release, Blocker } = genBlocker();
    const model = glue(0);
    // 第二次渲染时已经有数据了，不再请求
    const Child = () => <>{useModel<number>(model, (s) => (s || later(7, 5)), [], options)[0]}</>;
    block();
    const { container } = render(<Suspense fallback="loading"><Child /><Blocker /></Suspense>);
    await waitFor(() => model() === 7);
    release();
    await waitFor(() => container.textContent === '7');
    expect(calls.filter(([type]) => type === 'change')).toEqual([['change', 7]]);
  });

  test('the old model updates while switching model in a transition', async () => {
    const { block, release, Blocker } = genBlocker();
    const a = glue('a');
    const b = glue('b');
    let update: (switched: boolean) => void = () => undefined;
    const Child = ({ model }: { model: FemoModel<string> }) => <>{useModel(model)[0]}</>;
    const App = () => {
      const [switched, updateSwitched] = React.useState(false);
      update = updateSwitched;
      return <Suspense fallback="loading"><Child model={switched ? b : a} />{switched ? <Blocker /> : null}</Suspense>;
    };
    const { container } = render(<App />);
    block();
    startTransition(() => update(true));
    await wait(20);
    act(() => { a('a2'); });
    await waitFor(() => container.textContent === 'a2');
    release();
    await waitFor(() => container.textContent === 'b');
    act(() => { b('b2'); });
    expect(container.textContent).toBe('b2');
  });
});

(Activity ? test : test.skip)('Activity mounted as hidden', async () => {
  const calls: number[] = [];
  const before = callbackToModelsMap.size;
  const outside = glue(0);
  const Child = ({ count }: { count: number }) => {
    const [state] = useModel(0, () => later(count, 5), [count], { onChange: (s: number) => { calls.push(s); } });
    const [derived] = useDerivedState(() => outside() * 10, [outside]);
    return <>{`${state}/${derived}`}</>;
  };
  const App = ({ count, mode }: { count: number; mode: 'visible' | 'hidden' }) => <Activity mode={mode}><Child count={count} /></Activity>;
  const { container, rerender, unmount } = render(<App count={1} mode="hidden" />);
  await waitFor(() => calls.length === 1);
  outside(1);
  rerender(<App count={2} mode="hidden" />);
  await waitFor(() => calls.length === 2);
  expect(calls).toEqual([1, 2]);
  // 还没有提交，超时后订阅会被回收
  await waitForReclaim();
  expect(callbackToModelsMap.size).toBe(before);
  rerender(<App count={2} mode="visible" />);
  await waitFor(() => container.textContent === '2/10');
  act(() => { outside(2); });
  expect(container.textContent).toBe('2/20');
  unmount();
  expect(callbackToModelsMap.size).toBe(before);
});

test('dependencies which are no longer used do not trigger calculation', () => {
  const a = glue(1);
  const b = glue(2);
  const callback = jest.fn();
  const App = ({ dep }: { dep: FemoModel<number> }) => {
    const [state] = useDerivedState(0, () => {
      callback();
      return dep();
    }, [dep]);
    return <>{state}</>;
  };
  const { container, rerender } = render(<App dep={a} />);
  rerender(<App dep={b} />);
  callback.mockClear();
  act(() => { a(10); });
  expect(callback).not.toHaveBeenCalled();
  act(() => { b(20); });
  expect(container.textContent).toBe('20');
});

// 更换之后、重新订阅之前，旧的订阅仍然有效
describe('the old one updates before the new one is subscribed', () => {
  const Trigger = ({ active, update }: { active: boolean; update: () => void }) => {
    React.useLayoutEffect(() => {
      if (active) update();
    }, [active]);
    return null;
  };

  test('model of useDerivedStateWithModel', async () => {
    const a = glue('a');
    const b = glue('b');
    const Child = ({ model }: { model: FemoModel<string> }) => <>{useDerivedStateWithModel(model, (s) => s, [1])[0]}</>;
    const App = ({ switched }: { switched: boolean }) => (
      <><Trigger active={switched} update={() => a('a2')} /><Child model={switched ? b : a} /></>
    );
    const { container, rerender } = render(<App switched={false} />);
    rerender(<App switched />);
    await wait(10);
    expect(b()).toBe('b');
    act(() => { b('b2'); });
    expect(container.textContent).toBe('b2');
  });

  test('control of useModel', async () => {
    const genControl = (data: string) => glue({ loading: false, successful: true, data });
    const a = genControl('a');
    const b = genControl('b');
    const model = glue('init');
    const Child = ({ control }: { control: typeof a }) => {
      const [state, , { loading }] = useModel(model, undefined, [], { control });
      return <>{`${state}:${loading}`}</>;
    };
    const App = ({ switched }: { switched: boolean }) => (
      <>
        <Trigger active={switched} update={() => a({ loading: true, successful: true, data: 'a2' })} />
        <Child control={switched ? b : a} />
      </>
    );
    const { container, rerender } = render(<App switched={false} />);
    rerender(<App switched />);
    await wait(10);
    expect(model()).toBe('a');
    expect(container.textContent).toBe('a:false');
    act(() => { b({ loading: true, successful: true, data: 'b2' }); });
    expect(container.textContent).toBe('b2:true');
  });

  test('dependencies of useDerivedState', () => {
    const a = glue(1);
    const b = glue(10);
    const Child = ({ dep }: { dep: FemoModel<number> }) => <>{useDerivedState(() => dep() * 10, [dep])[0]}</>;
    const App = ({ switched }: { switched: boolean }) => (
      <><Trigger active={switched} update={() => a(2)} /><Child dep={switched ? b : a} /></>
    );
    const { container, rerender } = render(<App switched={false} />);
    rerender(<App switched />);
    expect(container.textContent).toBe('100');
    act(() => { b(20); });
    expect(container.textContent).toBe('200');
  });
});

test.each([
  ['sync', <T, >(value: T) => value],
  ['async', <T, >(value: T) => later(value, 5)],
])('callbacks are called when the model is returned from another useModel: %s service', async (_name, wrap) => {
  const onChange = jest.fn();
  const onUpdate = jest.fn();
  const Child = ({ model }: { model: FemoModel<number> }) => <>{useModel<number>(model, () => wrap(1), [], { onChange, onUpdate })[0]}</>;
  // 传递两层
  const Middle = ({ model }: { model: FemoModel<number> }) => <Child model={useModel(model)[1]} />;
  const App = () => <Middle model={useModel(0)[1]} />;
  const { container } = render(<App />);
  await waitFor(() => container.textContent === '1');
  expect(onChange.mock.calls).toEqual([[1, 0]]);
  expect(onUpdate.mock.calls).toEqual([[1, 0]]);
});

(Activity ? test : test.skip)('control updates while Activity is mounted as hidden', async () => {
  const control = glue({ loading: true, successful: false, data: '' });
  const Child = ({ count }: { count: number }) => {
    const [state, , { loading }] = useModel('init', undefined, [count], { control });
    return <>{`${state}:${loading}`}</>;
  };
  const App = ({ count, mode }: { count: number; mode: 'visible' | 'hidden' }) => <Activity mode={mode}><Child count={count} /></Activity>;
  const { container, rerender } = render(<App count={1} mode="hidden" />);
  await wait(20);
  control({ loading: false, successful: true, data: 'data' });
  rerender(<App count={2} mode="hidden" />);
  await wait(20);
  rerender(<App count={2} mode="visible" />);
  await waitFor(() => container.textContent === 'data:false');
});

describe('updates made by the component itself while rendering do not cause extra commits', () => {
  const countCommits = async (useHook: () => any) => {
    let commits = 0;
    const App = () => {
      const state = useHook();
      React.useLayoutEffect(() => { commits += 1; });
      return <>{state}</>;
    };
    const { container } = render(<App />);
    await wait(10);
    return [container.textContent, commits];
  };

  test.each<[string, () => any]>([
    ['useDerivedModel', () => useDerivedModel(0, 5, (source) => source)[0]],
    ['useBatchDerivedModel', () => useBatchDerivedModel(0, { source: 5, callback: (source: number) => source })[0]],
  ])('%s', async (_name, useHook) => {
    expect(await countCommits(useHook)).toEqual(['5', 1]);
  });

  test('dependencies are different in every render', async () => {
    const model = glue({ value: 1 });
    expect(await countCommits(() => {
      const [state] = useDerivedState(() => model().value, [model, {}]);
      useDerivedStateToModel(1, model, (_source, _prevSource, s) => ({ ...s }));
      return state;
    })).toEqual(['1', 1]);
  });
});

// 父组件需要先于子组件收到通知，否则子组件会使用过期的 props 或者数据
describe('ancestors are notified before descendants', () => {
  const list = [{ id: 1, name: 'a' }, { id: 2, name: 'b' }];

  test('useModel: an item is removed', async () => {
    const model = glue(list);
    const Item = ({ id }: { id: number }) => <>{(useModel(model)[0].find((item) => item.id === id) as typeof list[0]).name}</>;
    const App = () => <>{useModel(model)[0].map(({ id }) => <Item key={id} id={id} />)}</>;
    const { container } = render(<App />);
    // 不在 act 中更新：React 17 会在更新时同步渲染
    model([list[0]]);
    await waitFor(() => container.textContent === 'a');
  });

  test('useDerivedState: an item is removed', async () => {
    const model = glue(list);
    const Item = ({ id }: { id: number }) => (
      <>{useDerivedState(() => model().find((item) => item.id === id)?.name ?? 'removed', [model, id])[0]}</>
    );
    const App = () => <>{useModel(model)[0].map(({ id }) => <Item key={id} id={id} />)}</>;
    const { container } = render(<App />);
    model([list[0]]);
    await waitFor(() => container.textContent === 'a');
  });

  const setupNested = () => {
    const model = glue(1);
    const Child = ({ derived }: { derived: FemoModel<number> }) => <>{useDerivedState(() => model() + derived(), [model, derived])[0]}</>;
    const Parent = () => {
      const [state, derived] = useDerivedState(() => model() * 10, [model]);
      return <>{state}/<Child derived={derived} /></>;
    };
    return { model, Parent };
  };

  test('nested derived states', async () => {
    const { model, Parent } = setupNested();
    const { container } = render(<Parent />);
    expect(container.textContent).toBe('10/11');
    model(2);
    await waitFor(() => container.textContent === '20/22');
  });

  test('nested derived states: updated before mounted', () => {
    const { model, Parent } = setupNested();
    const Trigger = () => {
      React.useLayoutEffect(() => { model(2); }, []);
      return null;
    };
    const { container } = render(<><Trigger /><Parent /></>);
    expect(container.textContent).toBe('20/22');
  });

  (Activity ? test : test.skip)('nested derived states: subscriptions are restored', async () => {
    const { model, Parent } = setupNested();
    const App = ({ mode }: { mode: 'visible' | 'hidden' }) => <Activity mode={mode}><Parent /></Activity>;
    const { container, rerender } = render(<App mode="hidden" />);
    await waitFor(() => uncommittedSet.size > 0);
    await waitForReclaim();
    model(2);
    rerender(<App mode="visible" />);
    await waitFor(() => container.textContent === '20/22');
    model(3);
    await waitFor(() => container.textContent === '30/33');
    rerender(<App mode="hidden" />);
    await wait(10);
    model(4);
    rerender(<App mode="visible" />);
    await waitFor(() => container.textContent === '40/44');
    model(5);
    await waitFor(() => container.textContent === '50/55');
  });
});

test('control still works after being removed from options', () => {
  const control = glue({ loading: true, successful: false, data: '' });
  const App = ({ removed }: { removed: boolean }) => {
    const [state, , { loading }] = useModel('init', undefined, [], removed ? {} : { control });
    return <>{`${state}:${loading}`}</>;
  };
  const { container, rerender } = render(<App removed={false} />);
  rerender(<App removed />);
  act(() => { control({ loading: false, successful: true, data: 'data' }); });
  expect(container.textContent).toBe('data:false');
});

describe('updates before mounted are handled in order', () => {
  const Trigger = ({ update }: { update: () => void }) => {
    React.useLayoutEffect(update, []);
    return null;
  };

  test('the model is updated after its dependency', async () => {
    const dep = glue(1);
    const model = glue(0);
    const App = () => <>{useDerivedStateWithModel(model, () => dep() * 10, [dep])[0]}</>;
    const { container } = render(<><Trigger update={() => { dep(2); model(999); }} /><App /></>);
    await wait(10);
    expect(container.textContent).toBe('999');
    expect(model()).toBe(999);
  });

  test('every update of the dependency is calculated', async () => {
    const dep = glue(0);
    const App = () => <>{useDerivedState(0, (s: number) => s + dep(), [dep])[0]}</>;
    const { container } = render(<><Trigger update={() => { dep(1); dep(2); }} /><App /></>);
    await wait(10);
    expect(container.textContent).toBe('3');
  });

  test('the dependency is updated by a later sync service', async () => {
    const model = glue(0);
    const commits: string[] = [];
    const App = ({ count }: { count: number }) => {
      const [derived] = useDerivedState(() => model() * 10, [model, count]);
      const [state] = useModel(model, () => count, [count]);
      React.useLayoutEffect(() => { commits.push(`${derived}/${state}`); });
      return null;
    };
    const { rerender } = render(<App count={1} />);
    await wait(10);
    rerender(<App count={2} />);
    await wait(10);
    expect(commits).toEqual(['10/1', '20/2']);
  });
});

(Activity ? test : test.skip)('hidden before new dependencies are committed', async () => {
  const a = glue(1);
  const b = glue(10);
  const { block, release, Blocker } = genBlocker();
  let update: (state: { switched: boolean; mode: 'visible' | 'hidden' }) => void = () => undefined;
  const Child = ({ dep }: { dep: FemoModel<number> }) => <>{useDerivedState(() => dep() * 10, [dep])[0]}</>;
  const App = () => {
    const [{ switched, mode }, updateState] = React.useState<{ switched: boolean; mode: 'visible' | 'hidden' }>({ switched: false, mode: 'visible' });
    update = updateState;
    return (
      <>
        <Activity mode={mode}><Child dep={switched ? b : a} /></Activity>
        <Suspense fallback="">{switched ? <Blocker /> : null}</Suspense>
      </>
    );
  };
  const { container } = render(<App />);
  block();
  startTransition(() => update({ switched: true, mode: 'visible' }));
  await wait(20);
  b(20);
  act(() => update({ switched: true, mode: 'hidden' }));
  await wait(20);
  release();
  act(() => update({ switched: true, mode: 'visible' }));
  await waitFor(() => container.textContent === '200');
});

describe('reclaimed before committed', () => {
  test('callbacks of a request which is slower than the timeout', async () => {
    const before = callbackToModelsMap.size;
    const calls: any[] = [];
    const model = glue(0);
    const Child = () => <>{useModel(model, () => later(7, RECLAIM_TIME * 4), [], {
      suspense: { key: 'slow' },
      onChange: (...args) => { calls.push(['change', ...args]); },
      onUpdate: (...args) => { calls.push(['update', ...args]); },
    })[0]}</>;
    const { container, unmount } = render(<Suspense fallback="loading"><Child /></Suspense>);
    await waitForReclaim();
    expect(callbackToModelsMap.size).toBe(before);
    expect(calls).toEqual([]);
    await waitFor(() => container.textContent === '7');
    expect(calls).toEqual([['change', 7, 0], ['update', 7, 0]]);
    act(() => { model(8); });
    expect(container.textContent).toBe('8');
    unmount();
    await waitForReclaim();
    expect(callbackToModelsMap.size).toBe(before);
  });

  test('rendering takes longer than the timeout', async () => {
    const model = glue(1);
    const App = () => {
      const [state] = useModel(model);
      const [derived] = useDerivedState(() => model() * 10, [model]);
      const end = performance.now() + RECLAIM_TIME * 2;
      while (performance.now() < end);
      return <>{`${state}/${derived}`}</>;
    };
    const { container } = render(<App />);
    model(2);
    await waitFor(() => container.textContent === '2/20');
  });

  (Activity ? test : test.skip)('useSubscribe is restored with the latest value', async () => {
    const model = glue(0);
    const messages: number[] = [];
    const Child = () => {
      useSubscribe([model], (s) => { messages.push(s); }, false);
      return null;
    };
    const App = ({ mode }: { mode: 'visible' | 'hidden' }) => <Activity mode={mode}><Child /></Activity>;
    const { rerender, unmount } = render(<App mode="hidden" />);
    await waitFor(() => uncommittedSet.size > 0);
    model(1);
    expect(messages).toEqual([1]);
    await waitForReclaim();
    model(2);
    model(3);
    rerender(<App mode="visible" />);
    await waitFor(() => messages.length === 2);
    model(4);
    expect(messages).toEqual([1, 3, 4]);
    unmount();
    model(5);
    expect(messages).toEqual([1, 3, 4]);
  });
});

test('continuous updates in StrictMode', () => {
  const model = glue(0);
  const messages: number[] = [];
  const App = () => {
    const [state] = useModel(model);
    const [derived] = useDerivedState(() => model() * 10, [model]);
    useSubscribe([model], (s) => { messages.push(s); }, false);
    return <>{`${state}/${derived}`}</>;
  };
  const { container } = render(<StrictMode><App /></StrictMode>);
  messages.splice(0);
  [1, 2, 3].forEach((value) => {
    act(() => { model(value); });
    expect(container.textContent).toBe(`${value}/${value * 10}`);
  });
  expect(Array.from(new Set(messages))).toEqual([1, 2, 3]);
});

// 单独渲染 useModel，不会被其他 hook 的刷新掩盖
test('continuous updates of useModel after subscriptions are restored', async () => {
  const model = glue(0);
  const Child = () => <>{useModel(model)[0]}</>;
  const Wrapper: any = Activity || React.Fragment;
  const getProps = (mode: 'visible' | 'hidden') => (Activity ? { mode } : {});
  const app = <StrictMode><Child /></StrictMode>;
  const { container, rerender } = render(<Wrapper {...getProps('visible')}>{app}</Wrapper>);
  rerender(<Wrapper {...getProps('hidden')}>{app}</Wrapper>);
  await wait(10);
  rerender(<Wrapper {...getProps('visible')}>{app}</Wrapper>);
  await wait(10);
  [1, 2, 3].forEach((value) => {
    act(() => { model(value); });
    expect(container.textContent).toBe(`${value}`);
  });
});

describe('restore subscriptions', () => {
  const testActivity = Activity ? test : test.skip;

  const renderInActivity = (Child: React.FC, initialMode: 'visible' | 'hidden' = 'hidden') => {
    let setMode: (mode: 'visible' | 'hidden') => void = () => undefined;
    // 引用不变，切换 mode 时不会因为父组件刷新而重新渲染
    const child = <Child />;
    const App = () => {
      const [mode, updateMode] = React.useState(initialMode);
      setMode = updateMode;
      return <Activity mode={mode}>{child}</Activity>;
    };
    const { container } = render(<App />);
    return {
      container,
      toggle: async (mode: 'visible' | 'hidden') => {
        act(() => setMode(mode));
        await wait(20);
      },
    };
  };
  // 首次就隐藏，并且订阅已经被回收
  const renderReclaimed = async (Child: React.FC) => {
    const result = renderInActivity(Child);
    await waitFor(() => uncommittedSet.size > 0);
    await waitForReclaim();
    return result;
  };

  testActivity('later update of the model is not overwritten by control', async () => {
    const model = glue(0);
    const control = glue<any>({ loading: true, successful: false });
    const { container, toggle } = await renderReclaimed(() => <>{useModel(model, undefined, [], { control })[0]}</>);
    control({ loading: false, successful: true, data: 1 });
    model(5);
    await toggle('visible');
    expect(container.textContent).toBe('5');
    expect(model()).toBe(5);
  });

  testActivity.each([[false], [true]])('later update of the model is not overwritten by derived state, keepSilent: %s', async (keepSilent) => {
    const model = glue(0);
    const dep = glue(1);
    const { container, toggle } = await renderReclaimed(() => {
      // keepSilent 时自身不刷新，需要搭配 useModel 使用
      useModel(model);
      return <>{useDerivedStateWithModel(model, () => dep() * 10, [dep], true, keepSilent)[0]}</>;
    });
    dep(2);
    model(5);
    await toggle('visible');
    expect(container.textContent).toBe('5');
    expect(model()).toBe(5);
    // 之后仍然响应依赖的变更
    act(() => { dep(3); });
    await waitFor(() => container.textContent === '30');
  });

  testActivity('data of control is kept when it is loading again', async () => {
    const model = glue(0);
    const control = glue<any>({ loading: true, successful: false });
    const { container, toggle } = await renderReclaimed(() => {
      const [state, , { loading }] = useModel(model, undefined, [], { control });
      return <>{`${state}:${loading}`}</>;
    });
    control({ loading: false, successful: true, data: 1 });
    control({ loading: true, successful: false });
    await toggle('visible');
    expect(container.textContent).toBe('1:true');
  });

  testActivity('components sharing the model are refreshed by control of a later one', async () => {
    const model = glue(0);
    const control = glue<any>({ loading: true, successful: false });
    const First = () => <>{useModel(model)[0]}/</>;
    const Second = () => <>{useModel(model, undefined, [], { control })[0]}</>;
    const { container, toggle } = await renderReclaimed(() => <><First /><Second /></>);
    control({ loading: false, successful: true, data: 1 });
    await toggle('visible');
    expect(container.textContent).toBe('1/1');
  });

  testActivity('outdated derived state is not notified', async () => {
    const model = glue(0);
    const dep = glue(1);
    const notices: number[] = [];
    model.onChange((s) => { notices.push(s); });
    const { container, toggle } = await renderReclaimed(() => (
      <>{useDerivedStateWithModel(model, () => dep() * 10, [dep])[0]}</>
    ));
    dep(2);
    await toggle('visible');
    expect(container.textContent).toBe('20');
    expect(notices).toEqual([20]);
  });

  testActivity('derived state is notified even if the recalculated value is the same', async () => {
    const model = glue(0);
    const dep = glue(1);
    const notices: number[] = [];
    model.onChange((s) => { notices.push(s); });
    const { toggle } = await renderReclaimed(() => (
      <>{useDerivedStateWithModel(model, () => (dep() > 0 ? 10 : 20), [dep])[0]}</>
    ));
    dep(2);
    await toggle('visible');
    expect(notices).toEqual([10]);
    expect(model()).toBe(10);
  });

  testActivity('callbacks run once when subscriptions are restored in a callback', async () => {
    const model = glue(0);
    const calls: string[] = [];
    let setMode: (mode: 'visible' | 'hidden') => void = () => undefined;
    const Child = () => <>{useModel(model)[0]}</>;
    const App = () => {
      const [mode, updateMode] = React.useState<'visible' | 'hidden'>('visible');
      setMode = updateMode;
      return <Activity mode={mode}><Child /></Activity>;
    };
    const { container } = render(<App />);
    await wait(10);
    act(() => setMode('hidden'));
    await wait(10);
    model.onChange((s) => {
      calls.push(`a${s}`);
      if (s === 1) flushSync(() => setMode('visible'));
    });
    model.onChange((s) => { calls.push(`b${s}`); });
    model(1);
    await waitFor(() => container.textContent === '1');
    expect(calls).toEqual(['a1', 'b1']);
  });

  testActivity('data which is already rendered while hidden does not cause another render', async () => {
    const model = glue(0);
    let count = 0;
    const { container, toggle } = await renderReclaimed(() => {
      const [state, , { loading }] = useModel(model, () => later(1, RECLAIM_TIME * 3), []);
      count += 1;
      return <>{`${state}:${loading}`}</>;
    });
    await waitFor(() => model() === 1);
    await wait(20);
    count = 0;
    await toggle('visible');
    expect(container.textContent).toBe('1:false');
    expect(count).toBe(0);
  });

  testActivity('derived state which is already rendered while hidden does not cause another render', async () => {
    let count = 0;
    let setId: (id: number) => void = () => undefined;
    const { container, toggle } = await renderReclaimed(() => {
      const [id, updateId] = React.useState(1);
      setId = updateId;
      const [state] = useDerivedState(() => id * 10, [id]);
      count += 1;
      return <>{state}</>;
    });
    act(() => setId(2));
    await wait(20);
    count = 0;
    await toggle('visible');
    expect(container.textContent).toBe('20');
    expect(count).toBe(0);
  });

  // 逐个恢复时不能每次都扫描全部订阅。比较扫描次数，不依赖耗时
  testActivity('restoring many subscriptions of a model does not scan all of them every time', async () => {
    const model = glue(0);
    const Row = () => <i>{useModel(model)[0]}</i>;
    const rows = Array.from({ length: 200 }).map((_, i) => <Row key={`${i + 1}`} />);
    const { container, toggle } = renderInActivity(() => <>{rows}</>, 'visible');
    await toggle('hidden');
    const spy = jest.spyOn(Array, 'from');
    const isCallbacks = ([list]: any[]) => list instanceof Set && list.size > 100;
    await toggle('visible');
    const scans = spy.mock.calls.filter(isCallbacks).length;
    spy.mockRestore();
    expect(scans).toBeLessThan(5);
    act(() => { model(1); });
    expect(container.textContent).toBe('1'.repeat(200));
  });
});

test('switch the model back while a request is pending', async () => {
  const a = glue(0);
  const b = glue(100);
  let commits = 0;
  let setModel: (model: FemoModel<number>) => void = () => undefined;
  let update: FemoModel<number> = a;
  const App = () => {
    const [{ model }, updateModel] = React.useState({ model: a });
    setModel = (m) => updateModel({ model: m });
    const [state, clonedModel] = useModel(model);
    update = clonedModel;
    React.useLayoutEffect(() => { commits += 1; });
    return <>{state}</>;
  };
  const { container } = render(<App />);
  const request = update.race(later(7, 40));
  await wait(5);
  act(() => setModel(b));
  act(() => setModel(a));
  await wait(5);
  commits = 0;
  await request;
  await waitFor(() => container.textContent === '7');
  await wait(10);
  expect(commits).toBe(1);
  // 复用了回调，切换后仍然能响应更新
  act(() => { a(8); });
  expect(container.textContent).toBe('8');
  act(() => { a(9); });
  expect(container.textContent).toBe('9');
});

describeConcurrent('switch the model back before the new one is committed', () => {
  test('still responds to updates', async () => {
    const a = glue(0);
    const b = glue(100);
    const { block, release, Blocker } = genBlocker();
    let setModel: (model: FemoModel<number>) => void = () => undefined;
    const Child = ({ model }: { model: FemoModel<number> }) => <>{useModel(model)[0]}</>;
    const App = () => {
      const [{ model }, updateModel] = React.useState({ model: a });
      setModel = (m) => updateModel({ model: m });
      return <><Child model={model} /><Suspense fallback="">{model === b ? <Blocker /> : null}</Suspense></>;
    };
    const { container } = render(<Suspense fallback=""><App /></Suspense>);
    block();
    startTransition(() => setModel(b));
    await wait(20);
    act(() => setModel(a));
    await wait(20);
    release();
    await wait(20);
    [1, 2].forEach((value) => {
      act(() => { a(value); });
      expect(container.textContent).toBe(`${value}`);
    });
  });
});
