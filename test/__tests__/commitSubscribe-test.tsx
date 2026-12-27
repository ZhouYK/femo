import * as React from 'react';
import { FemoModel } from '../../index';
import {
  glue, useBatchDerivedModel, useDerivedModel, useDerivedState, useDerivedStateToModel, useDerivedStateWithModel, useModel,
} from '../../src';
import { callbackToModelsMap } from '../../src/core/unsubscribe';
import { act, reactMajor, render } from '../utils/react';

const { Suspense } = React;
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

describe('no subscription left when the render is discarded', () => {
  test('render throws', () => {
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
    expect(callbackToModelsMap.size).toBe(before);
  });

  test('suspended by a promise which never settles', () => {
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
  // 还没有挂载，不应该有订阅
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
