import React, { useEffect, useLayoutEffect, useState } from 'react';
import { flushSync, unstable_batchedUpdates as batchedUpdates } from 'react-dom';
import { glue, useDerivedState, useDerivedStateWithModel } from '../../src';
import { modelToCallbacksMap } from '../../src/core/unsubscribe';
import { act, reactMajor, render } from '../utils/react';

const wait = (time: number) => new Promise((resolve) => { setTimeout(resolve, time); });

type Hook = (callback: (state?: any) => any, deps: any[]) => any;
const hooks: [string, Hook][] = [
  ['useDerivedState', (callback, deps) => useDerivedState(callback, deps)[0]],
  ['useDerivedStateWithModel', (callback, deps) => {
    const [model] = useState(() => glue<any>(''));
    return useDerivedStateWithModel(model, callback, deps)[0];
  }],
];

class Boundary extends React.Component<{ children?: React.ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};

  static getDerivedStateFromError(error: Error) { return { error }; }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return <button onClick={() => this.setState({ error: undefined })}>{error.message}</button>;
  }
}

// https://github.com/ZhouYK/femo/issues/124
describe.each(hooks)('切换依赖时 callback 抛错：%s', (_name, useDerived) => {
  let spy: jest.SpyInstance;
  // React 17 会在开发模式下把错误再抛到 window 上
  const prevent = (e: Event) => e.preventDefault();
  beforeEach(() => {
    spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    window.addEventListener('error', prevent);
  });
  afterEach(() => {
    spy.mockRestore();
    window.removeEventListener('error', prevent);
  });

  const createModels = (): Record<string, any> => ({ a: glue({ name: 'a0' }), b: glue(null) });
  const read = (model: any) => {
    const data = model();
    if (!data) throw new Error('没有数据');
    return data.name;
  };

  // 状态放在错误边界外，重试时仍然是切换后的依赖
  const renderUser = (getDeps: (models: Record<string, any>, id: string) => any[]) => {
    const models = createModels();
    let setId: (id: string) => void = () => undefined;
    const User = ({ id }: { id: string }) => <>{useDerived(() => read(models[id]), getDeps(models, id))}</>;
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      return <Boundary><User id={id} /></Boundary>;
    };
    const { container } = render(<App />);
    return { models, container, setId: (id: string) => act(() => setId(id)) };
  };

  const depsList: [string, (models: Record<string, any>, id: string) => any[]][] = [
    ['更换 model', (models, id) => [models[id]]],
    ['model 不变，更换其他值', (models, id) => [models.a, models.b, id]],
    ['数量变化', (models, id) => (id === 'a' ? [models.a] : [models.a, models.b])],
  ];
  test.each(depsList)('%s时，错误边界能收到错误，重试后显示新的数据并继续更新', (_deps, getDeps) => {
    const { models, container, setId } = renderUser(getDeps);
    expect(container.textContent).toBe('a0');

    setId('b');
    expect(container.textContent).toBe('没有数据');
    expect(modelToCallbacksMap.has(models.a)).toBe(false);

    act(() => { models.b({ name: 'b1' }); });
    act(() => { (container.querySelector('button') as HTMLButtonElement).click(); });
    expect(container.textContent).toBe('b1');
    act(() => { models.b({ name: 'b2' }); });
    expect(container.textContent).toBe('b2');
  });

  test('callback 抛出 promise 时显示加载中，完成后显示新的数据并继续更新', async () => {
    const models = createModels();
    let setId: (id: string) => void = () => undefined;
    let finish: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => { finish = resolve; });
    const User = ({ id }: { id: string }) => (
      <i>{useDerived(() => {
        if (!models[id]()) throw promise;
        return models[id]().name;
      }, [models[id]])}</i>
    );
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      return <React.Suspense fallback="加载中"><User id={id} /></React.Suspense>;
    };
    const { container } = render(<App />);
    act(() => setId('b'));
    await wait(30);
    expect(container.textContent).toContain('加载中');

    models.b({ name: 'b1' });
    finish();
    await wait(500);
    expect(container.textContent).toBe('b1');
    models.b({ name: 'b2' });
    await wait(30);
    expect(container.textContent).toBe('b2');
  });

  // 切换到 b 时没有数据，同时清空 a
  const clears: [string, (id: string, clear: (id: string) => void) => void][] = [
    ['useLayoutEffect', (id, clear) => useLayoutEffect(() => { if (id === 'b') clear('a'); }, [id])],
    ['useEffect', (id, clear) => useEffect(() => { if (id === 'b') clear('a'); }, [id])],
  ];
  test.each(clears)('在外层的 %s 中清空之前的 model，不会报错，完成后显示新的数据', async (_effect, useClear) => {
    const models = createModels();
    let setId: (id: string) => void = () => undefined;
    let finish: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => { finish = resolve; });
    const User = ({ id }: { id: string }) => (
      <i>{useDerived(() => {
        if (id === 'b' && !models.b()) throw promise;
        return models[id]().name;
      }, [models[id]])}</i>
    );
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      useClear(id, (prev) => models[prev](null));
      return <React.Suspense fallback="加载中"><User id={id} /></React.Suspense>;
    };
    const { container } = render(<Boundary><App /></Boundary>);
    await wait(30);
    act(() => setId('b'));
    await wait(30);
    expect(container.textContent).toContain('加载中');

    models.b({ name: 'b1' });
    finish();
    await wait(500);
    expect(container.textContent).toBe('b1');
    models.b({ name: 'b2' });
    await wait(30);
    expect(container.textContent).toBe('b2');
  });

  test('在外层清空之前的 model 时，错误边界收到的是新的依赖的错误', () => {
    const models = createModels();
    let setId: (id: string) => void = () => undefined;
    const User = ({ id }: { id: string }) => <>{useDerived(() => read(models[id]), [models[id]])}</>;
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      useLayoutEffect(() => { if (id === 'b') models.a(null); }, [id]);
      return <Boundary><User id={id} /></Boundary>;
    };
    const { container } = render(<App />);
    act(() => setId('b'));
    expect(container.textContent).toBe('没有数据');
  });

  test('依赖同一个 model 和 id，在 callback 中抛出请求时，最后显示新的数据，不会一直请求', async () => {
    const user = glue<any>({ id: 1, name: '用户1' });
    const requests: number[] = [];
    const pending: Record<number, Promise<void>> = {};
    const load = (id: number) => {
      if (!pending[id]) {
        requests.push(id);
        pending[id] = wait(20).then(() => {
          delete pending[id];
          user({ id, name: `用户${id}` });
        });
        pending[id].catch(() => undefined);
      }
      return pending[id];
    };
    let setId: (id: number) => void = () => undefined;
    const User = ({ id }: { id: number }) => (
      <i>{useDerived(() => {
        if (user().id !== id) throw load(id);
        return user().name;
      }, [user, id])}</i>
    );
    const App = () => {
      const [id, set] = useState(1);
      setId = set;
      return <React.Suspense fallback="加载中"><User id={id} /></React.Suspense>;
    };
    const { container } = render(<App />);
    act(() => setId(2));
    await wait(600);
    expect(container.textContent).toBe('用户2');
    // 更新 user 时，会用之前的 callback 计算，所以可能会多请求
    expect(requests.length).toBeLessThanOrEqual(3);
    const { length } = requests;
    await wait(200);
    expect(requests).toHaveLength(length);
  });

  if (reactMajor >= 18) {
    test('React 重试渲染时不再抛错，显示新的数据并继续更新', () => {
      const models: Record<string, any> = { a: glue('a0'), b: glue('b0') };
      let setId: (id: string) => void = () => undefined;
      let failed = false;
      const App = () => {
        const [id, set] = useState('a');
        setId = set;
        return <>{useDerived(() => {
          if (id === 'b' && !failed) {
            failed = true;
            throw new Error('第一次失败');
          }
          return models[id]();
        }, [models[id]])}</>;
      };
      const { container } = render(<Boundary><App /></Boundary>);
      act(() => setId('b'));
      expect(failed).toBe(true);
      expect(container.textContent).toBe('b0');
      act(() => { models.b('b1'); });
      expect(container.textContent).toBe('b1');
    });
  }
});

const start = (React as any).startTransition;
const switches: [string, (callback: () => void) => void][] = [
  ['普通切换', (callback) => act(callback)],
  ...(start ? [['transition', start] as [string, (callback: () => void) => void]] : []),
];

describe.each(hooks)('切换依赖时挂起，累积的数据不会丢失更新：%s', (name, useDerived) => {
  const renderRoom = (change: (callback: () => void) => void) => {
    const message = glue('m0');
    let setId: (id: number) => void = () => undefined;
    let finish: () => void = () => undefined;
    let ready = false;
    const promise = new Promise<void>((resolve) => { finish = resolve; });
    const Room = React.memo(({ id }: { id: number }) => {
      const list = useDerived((state?: any) => {
        if (id === 2 && !ready) throw promise;
        return [...(Array.isArray(state) ? state : []), message()];
      }, [message, id]);
      return <i>{list.join()}</i>;
    });
    const App = () => {
      const [id, set] = useState(1);
      setId = set;
      return <React.Suspense fallback="加载中"><Room id={id} /></React.Suspense>;
    };
    const { container } = render(<App />);
    return {
      message,
      // 切换依赖会重新计算，最后一条可能重复，这里只检查有没有丢失
      list: () => (container.querySelector('i')?.textContent || '').split(',')
        .filter((value, index, all) => all.indexOf(value) === index).join(),
      setId: (id: number) => change(() => setId(id)),
      finish: () => { ready = true; finish(); },
    };
  };

  // useDerivedStateWithModel 在页面提交后才写入 model，没有切换时，同一个任务中的多次更新也只计算最后一次
  const intervals = name === 'useDerivedState' ? [0, 40] : [40];
  const cases = switches.reduce<[string, number, (callback: () => void) => void][]>(
    (all, [label, change]) => [...all, ...intervals.map((time) => [label, time, change] as [string, number, typeof change])], [],
  );
  const send = async (message: any, time: number) => {
    for (const value of ['m1', 'm2', 'm3']) {
      message(value);
      if (time) await wait(time);
    }
    await wait(50);
  };

  test.each(cases)('%s，挂起期间连续更新，间隔 %d 毫秒', async (_name, time, change) => {
    const { message, list, setId, finish } = renderRoom(change);
    await wait(30);
    setId(2);
    await wait(50);
    await send(message, time);
    finish();
    await wait(500);
    expect(list()).toBe('m0,m1,m2,m3');
  });

  test.each(cases)('%s，挂起期间连续更新后放弃切换，间隔 %d 毫秒', async (_name, time, change) => {
    const { message, list, setId } = renderRoom(change);
    await wait(30);
    setId(2);
    await wait(50);
    await send(message, time);
    setId(1);
    await wait(400);
    expect(list()).toBe('m0,m1,m2,m3');
  });

  test.each(cases)('%s，放弃切换后连续更新，间隔 %d 毫秒', async (_name, time, change) => {
    const { message, list, setId } = renderRoom(change);
    await wait(30);
    setId(2);
    await wait(50);
    setId(1);
    await wait(400);
    await send(message, time);
    expect(list()).toBe('m0,m1,m2,m3');
  });
});

test.each(switches)('%s，同时更换传入的 model 和依赖并挂起，更新新的 model 后放弃切换，不会写进之前的 model', async (_name, change) => {
  const owns: Record<string, any> = { a: glue<any>('own-a'), b: glue<any>('own-b') };
  const models: Record<string, any> = { a: glue('a0'), b: glue('b0') };
  let setId: (id: string) => void = () => undefined;
  const promise = new Promise<void>(() => undefined);
  const User = ({ id }: { id: string }) => (
    <i>{useDerivedStateWithModel(owns[id], () => {
      if (id === 'b') throw promise;
      return models[id]();
    }, [models[id]])[0]}</i>
  );
  const App = () => {
    const [id, set] = useState('a');
    setId = set;
    return <React.Suspense fallback="加载中"><User id={id} /></React.Suspense>;
  };
  const { container } = render(<App />);
  await wait(30);
  change(() => setId('b'));
  await wait(50);
  owns.b('b-local');
  await wait(50);
  expect(owns.a()).toBe('a0');
  change(() => setId('a'));
  await wait(400);
  expect(container.querySelector('i')?.textContent).toBe('a0');
  expect(owns.a()).toBe('a0');
  expect(owns.b()).toBe('b-local');
});

if (reactMajor < 18) {
  test('更新 model 时同步渲染抛错，没有错误边界时，更新 model 的地方能收到错误', () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const prevent = (e: Event) => e.preventDefault();
    window.addEventListener('error', prevent);
    const model = glue({ id: 1 });
    const App = () => {
      const { id } = model();
      return <>{useDerivedState(() => {
        if (id === 2) throw new Error('切换失败');
        return id;
      }, [model, id])[0]}</>;
    };
    render(<App />);
    expect(() => model({ id: 2 })).toThrow('切换失败');
    window.removeEventListener('error', prevent);
    spy.mockRestore();
  });
}

test('依赖不是数组时不报错', () => {
  const model = glue('a0');
  let refresh: (state: any) => void = () => undefined;
  const App = () => {
    const [, set] = useState({});
    refresh = set;
    return <>{useDerivedState(() => model(), { length: 0 } as any)[0]}</>;
  };
  const { container } = render(<App />);
  act(() => refresh({}));
  expect(container.textContent).toBe('a0');
});

if (reactMajor >= 18) {
  test('transition 挂起期间之前的 callback 报错时，由更新 model 的地方收到，旧的页面不变', async () => {
    const model = glue<any>({ name: 'a0' });
    const promise = new Promise<void>(() => undefined);
    let setId: (id: number) => void = () => undefined;
    const App = () => {
      const [id, set] = useState(1);
      setId = set;
      return <>{useDerivedState(() => {
        if (id === 2) throw promise;
        return model().name;
      }, [model, id])[0]}</>;
    };
    const { container } = render(<Boundary><React.Suspense fallback="加载中"><App /></React.Suspense></Boundary>);
    await wait(30);
    start(() => setId(2));
    await wait(50);
    expect(() => model(null)).toThrow();
    await wait(50);
    expect(container.textContent).toBe('a0');
    model({ name: 'a1' });
    await wait(50);
    expect(container.textContent).toBe('a1');
  });

  test('transition 中同时更换传入的 model 和依赖并挂起时，之前的依赖更新，旧的页面仍然会更新', async () => {
    const owns: Record<string, any> = { a: glue('own-a'), b: glue('own-b') };
    const models: Record<string, any> = { a: glue('a0'), b: glue(null) };
    let setId: (id: string) => void = () => undefined;
    let finish: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => { finish = resolve; });
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      return <>{useDerivedState(owns[id], () => {
        if (!models[id]()) throw promise;
        return models[id]();
      }, [models[id]])[0]}</>;
    };
    const { container } = render(<React.Suspense fallback="加载中"><App /></React.Suspense>);
    act(() => { models.a('a1'); });
    expect(container.textContent).toBe('a1');
    (React as any).startTransition(() => setId('b'));
    await wait(50);

    for (const value of ['a2', 'a3']) {
      models.a(value);
      await wait(50);
      expect(container.textContent).toBe(value);
      expect(owns.a()).toBe(value);
      expect(owns.b()).toBe('own-b');
    }

    models.b('b1');
    finish();
    await wait(200);
    expect(container.textContent).toBe('b1');
    expect(owns.b()).toBe('b1');
  });
}

// 放弃切换：切换到 b 时挂起，再切换回 a
describe.each(switches)('切换失败期间更新 model：%s', (name, change) => {
  const never = new Promise<void>(() => undefined);

  const editHooks: [string, (callback: () => any, deps: any[]) => [any, any]][] = [
    ['useDerivedState', (callback, deps) => {
      const [value, model] = useDerivedState(callback, deps);
      return [value, model];
    }],
    ['useDerivedStateWithModel', (callback, deps) => {
      const [model] = useState(() => glue<any>(''));
      return [useDerivedStateWithModel(model, callback, deps)[0], model];
    }],
  ];
  const renderEdit = (useEdit: (callback: () => any, deps: any[]) => [any, any], getDeps: (models: Record<string, any>, id: string) => any[]) => {
    const models: Record<string, any> = { a: glue('a0'), b: glue('b0') };
    let setId: (id: string) => void = () => undefined;
    let derived: any;
    const User = React.memo(({ id }: { id: string }) => {
      const [value, model] = useEdit(() => {
        if (id === 'b') throw never;
        return models[id]();
      }, getDeps(models, id));
      derived = model;
      return <i>{value}</i>;
    });
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      return <React.Suspense fallback="加载中"><User id={id} /></React.Suspense>;
    };
    const { container } = render(<App />);
    return {
      models,
      setId: (id: string) => change(() => setId(id)),
      edit: (value: string) => derived(value),
      values: () => [container.querySelector('i')?.textContent, derived()],
    };
  };
  const depsList: [string, (models: Record<string, any>, id: string) => any[]][] = [
    ['更换 model', (models, id) => [models[id]]],
    ['更换其他值', (models, id) => [models.a, id]],
  ];
  describe.each(editHooks)('%s', (_hook, useEdit) => {
    // transition 中页面没有离开过 a，不会写入 model
    if (name !== 'transition') {
      test.each(depsList)('%s，放弃切换后重新计算，页面和 model 一致', async (_deps, getDeps) => {
        const { models, setId, edit, values } = renderEdit(useEdit, getDeps);
        await wait(30);
        setId('b');
        await wait(50);
        edit('typed1');
        await wait(50);
        edit('typed2');
        await wait(50);
        setId('a');
        await wait(400);
        expect(values()).toEqual(['a0', 'a0']);
        edit('typed3');
        await wait(50);
        expect(values()).toEqual(['typed3', 'typed3']);
        models.a('a1');
        await wait(50);
        expect(values()).toEqual(['a1', 'a1']);
      });

      test.each(depsList)('%s，切换前清空派生的 model，放弃切换后不会一直是空的', async (_deps, getDeps) => {
        const { setId, edit, values } = renderEdit(useEdit, getDeps);
        await wait(30);
        for (const id of ['b', 'a']) {
          act(() => { edit(null as any); });
          setId(id);
          await wait(id === 'b' ? 50 : 400);
        }
        expect(values()).toEqual(['a0', 'a0']);
      });
    }

    test.each(depsList)('%s，期间依赖也更新了，放弃切换后显示依赖的新数据，页面和 model 一致', async (_deps, getDeps) => {
      const { models, setId, edit, values } = renderEdit(useEdit, getDeps);
      await wait(30);
      setId('b');
      await wait(50);
      edit('typed1');
      await wait(50);
      models.a('a1');
      await wait(50);
      setId('a');
      await wait(400);
      expect(values()).toEqual(['a1', 'a1']);
    });
  });

  // 切换到 b 时挂起，完成后的结果和切换前相同
  const renderSame = () => {
    const own = glue<any>('');
    const models: Record<string, any> = { a: glue('在职'), b: glue('在职') };
    let setId: (id: string) => void = () => undefined;
    let resolve: () => void = () => undefined;
    let ready = false;
    const promise = new Promise<void>((r) => { resolve = r; });
    const User = ({ id }: { id: string }) => (
      <i>{useDerivedStateWithModel(own, () => {
        if (id === 'b' && !ready) throw promise;
        return models[id]();
      }, [models[id]])[0]}</i>
    );
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      return <React.Suspense fallback="加载中"><User id={id} /></React.Suspense>;
    };
    const { container } = render(<App />);
    return {
      own,
      setId: (id: string) => change(() => setId(id)),
      finish: () => { ready = true; resolve(); },
      text: () => container.querySelector('i')?.textContent,
    };
  };
  // transition 中不会写入 model，和之前的版本一致
  if (name !== 'transition') {
    test('期间清空了传入的 model，完成后的结果和之前相同时，页面和 model 一致', async () => {
      const { own, setId, finish, text } = renderSame();
      await wait(30);
      setId('b');
      await wait(50);
      own(null);
      await wait(50);
      finish();
      await wait(400);
      expect(text()).toBe('在职');
      expect(own()).toBe('在职');
    });
  }

  test('传入的 model 使用返回新对象的 reducer 时，切换完成只通知一次', async () => {
    const own = glue<any>((state: any, data: any) => ({ ...state, ...data }), {});
    let setId: (id: number) => void = () => undefined;
    let resolve: () => void = () => undefined;
    let ready = false;
    const promise = new Promise<void>((r) => { resolve = r; });
    const User = ({ id }: { id: number }) => {
      const [value] = useDerivedStateWithModel(own, () => {
        if (id === 2 && !ready) throw promise;
        return { id };
      }, [id]);
      return <i>{value.id}</i>;
    };
    const App = () => {
      const [id, set] = useState(1);
      setId = set;
      return <React.Suspense fallback="加载中"><User id={id} /></React.Suspense>;
    };
    const { container } = render(<App />);
    await wait(30);
    const listener = jest.fn();
    own.onChange(listener);
    change(() => setId(2));
    await wait(50);
    ready = true;
    resolve();
    await wait(400);
    expect(container.querySelector('i')?.textContent).toBe('2');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  test('期间依赖变化后又变回原值，放弃切换后显示正确的数据', async () => {
    const models: Record<string, any> = { a: glue('a0'), b: glue('b0') };
    const shared = glue('s0');
    let setId: (id: string) => void = () => undefined;
    const User = ({ id }: { id: string }) => (
      <i>{useDerivedState(() => {
        if (id === 'b') throw never;
        return `${models[id]()}/${shared()}`;
      }, [models[id], shared])[0]}</i>
    );
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      return <React.Suspense fallback="加载中"><User id={id} /></React.Suspense>;
    };
    const { container } = render(<App />);
    await wait(30);
    change(() => setId('b'));
    await wait(50);
    models.a('a1');
    shared('s1');
    shared('s0');
    models.a('a0');
    await wait(50);
    change(() => setId('a'));
    await wait(400);
    expect(container.querySelector('i')?.textContent).toBe('a0/s0');
  });

  test('同一个组件的两个派生 hook 共用 model 时，放弃切换后显示一致', async () => {
    const own = glue<any>('');
    const models: Record<string, any> = { a: glue('a0'), b: glue('b0') };
    let setId: (id: string) => void = () => undefined;
    const User = ({ id }: { id: string }) => {
      const [first] = useDerivedStateWithModel(own, () => models[id](), [models[id]]);
      const [second] = useDerivedStateWithModel(own, () => {
        if (id === 'b') throw never;
        return models[id]();
      }, [models[id]]);
      return <i>{`${first}|${second}`}</i>;
    };
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      return <React.Suspense fallback="加载中"><User id={id} /></React.Suspense>;
    };
    const { container } = render(<App />);
    await wait(30);
    change(() => setId('b'));
    await wait(50);
    own('typed');
    await wait(50);
    change(() => setId('a'));
    await wait(400);
    expect(container.querySelector('i')?.textContent).toBe('a0|a0');
  });

  test('完成后的结果和 model 相同时，不会取代 model 正在进行的异步更新', async () => {
    const { own, setId, finish, text } = renderSame();
    await wait(30);
    setId('b');
    await wait(50);
    let done: (value: string) => void = () => undefined;
    own(() => new Promise<string>((r) => { done = r; }));
    finish();
    await wait(400);
    expect(text()).toBe('在职');
    done('离职');
    await wait(50);
    expect(text()).toBe('离职');
    expect(own()).toBe('离职');
  });

  test('期间 model 被改过又改回原值，不会取代之后发起的异步更新', async () => {
    const { own, setId, finish, text } = renderSame();
    await wait(30);
    setId('b');
    await wait(50);
    own(null);
    await wait(50);
    own('在职');
    await wait(50);
    let done: (value: string) => void = () => undefined;
    own.race(() => new Promise<string>((r) => { done = r; }));
    finish();
    await wait(400);
    expect(text()).toBe('在职');
    done('离职');
    await wait(50);
    expect(text()).toBe('离职');
    expect(own()).toBe('离职');
  });
});

// React 会重新执行 effect，而子组件使用 React.memo，不会再次渲染
describe.each(hooks)('切换失败后重新执行 effect：%s', (_name, useDerived) => {
  const never = new Promise<void>(() => undefined);
  const { Activity } = React as any;
  const renderMemo = (Wrapper: any) => {
    const models: Record<string, any> = { a: glue('a0'), b: glue('b0') };
    let setId: (id: string) => void = () => undefined;
    const User = React.memo(({ id }: { id: string }) => (
      <i>{useDerived(() => {
        if (id === 'b') throw never;
        return models[id]();
      }, [models[id]])}</i>
    ));
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      return <React.Suspense fallback="加载中"><User id={id} /></React.Suspense>;
    };
    const { container } = render(<Wrapper><App /></Wrapper>);
    return { models, setId: (id: string) => act(() => setId(id)), text: () => container.querySelector('i')?.textContent };
  };
  const expectUpdate = async ({ models, text }: ReturnType<typeof renderMemo>) => {
    for (const value of ['a1', 'a2']) {
      models.a(value);
      await wait(50);
      expect(text()).toBe(value);
    }
  };

  test('StrictMode 中放弃切换后继续更新', async () => {
    const result = renderMemo(React.StrictMode);
    await wait(30);
    result.setId('b');
    await wait(50);
    result.setId('a');
    await wait(400);
    await expectUpdate(result);
  });

  if (Activity) {
    test.each([['挂起中', false], ['放弃切换后', true]])('Activity 在%s隐藏再显示，继续更新', async (_when, abandonFirst) => {
      let setMode: (mode: string) => void = () => undefined;
      const Wrapper = ({ children }: { children?: React.ReactNode }) => {
        const [mode, set] = useState('visible');
        setMode = set;
        return <Activity mode={mode}>{children}</Activity>;
      };
      const result = renderMemo(Wrapper);
      const abandon = async () => {
        result.setId('a');
        await wait(400);
      };
      await wait(30);
      result.setId('b');
      await wait(50);
      if (abandonFirst) await abandon();
      act(() => setMode('hidden'));
      await wait(50);
      act(() => setMode('visible'));
      await wait(50);
      if (!abandonFirst) await abandon();
      await expectUpdate(result);
    });
  }
});

test('切换前依赖更新时 callback 抛错，放弃切换后显示依赖的新数据', async () => {
  const never = new Promise<void>(() => undefined);
  const models: Record<string, any> = { a: glue('a0'), b: glue('b0') };
  let ready = true;
  let setId: (id: string) => void = () => undefined;
  const User = ({ id }: { id: string }) => (
    <i>{useDerivedState(() => {
      if (id === 'b') throw never;
      if (!ready) throw new Error('没有准备好');
      return models[id]();
    }, [models[id]])[0]}</i>
  );
  const App = () => {
    const [id, set] = useState('a');
    setId = set;
    return <React.Suspense fallback="加载中"><User id={id} /></React.Suspense>;
  };
  const { container } = render(<App />);
  await wait(30);
  ready = false;
  expect(() => models.a('a1')).toThrow('没有准备好');
  ready = true;
  act(() => setId('b'));
  await wait(50);
  act(() => setId('a'));
  await wait(400);
  expect(container.querySelector('i')?.textContent).toBe('a1');
});

test.each(switches)('%s，同时更换传入的 model 和依赖并挂起，更新之前的 model 后放弃切换，更新不会丢失', async (_name, change) => {
  const never = new Promise<void>(() => undefined);
  const owns: Record<string, any> = { a: glue(''), b: glue('') };
  const models: Record<string, any> = { a: glue('a0'), b: glue('b0') };
  let setId: (id: string) => void = () => undefined;
  const User = ({ id }: { id: string }) => (
    <i>{useDerivedStateWithModel(owns[id], () => {
      if (id === 'b') throw never;
      return models[id]();
    }, [models[id]])[0]}</i>
  );
  const App = () => {
    const [id, set] = useState('a');
    setId = set;
    return <React.Suspense fallback="加载中"><User id={id} /></React.Suspense>;
  };
  render(<App />);
  await wait(30);
  change(() => setId('b'));
  await wait(50);
  owns.a('typed');
  await wait(50);
  change(() => setId('a'));
  await wait(400);
  expect(owns.a()).toBe('typed');
});

if (reactMajor >= 18) {
  test.each(switches)('%s，派生状态已经恢复，但是兄弟组件仍然挂起时，换回之前的 model，不会覆盖期间对它的更新', async (_name, change) => {
    const never = new Promise<void>(() => undefined);
    const owns: Record<string, any> = { a: glue(''), b: glue('') };
    const models: Record<string, any> = { a: glue('a0'), b: glue('b0') };
    let setId: (id: string) => void = () => undefined;
    let resolve: () => void = () => undefined;
    let ready = false;
    const promise = new Promise<void>((r) => { resolve = r; });
    const Sibling = ({ id }: { id: string }) => {
      if (id === 'b') throw never;
      return null;
    };
    const User = ({ id }: { id: string }) => (
      <i>{useDerivedStateWithModel(owns[id], () => {
        if (id === 'b' && !ready) throw promise;
        return models[id]();
      }, [models[id]])[0]}</i>
    );
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      return <React.Suspense fallback="加载中"><User id={id} /><Sibling id={id} /></React.Suspense>;
    };
    render(<App />);
    await wait(30);
    change(() => setId('b'));
    await wait(50);
    owns.b('edited');
    await wait(50);
    ready = true;
    resolve();
    await wait(400);
    owns.a('typed');
    await wait(50);
    change(() => setId('a'));
    await wait(400);
    expect(owns.a()).toBe('typed');
  });
}

// 切换到 b 已经计算成功，但是还没有提交：兄弟组件仍然挂起，或者 React 19 推迟显示刚加载完的内容
test.each([['兄弟组件仍然挂起', true], ['刚加载完', false]])('%s时放弃切换，子组件使用 React.memo，页面和 model 一致', async (_when, siblingPending) => {
  const never = new Promise<void>(() => undefined);
  const models: Record<string, any> = { a: glue('a0'), b: glue('b0') };
  let derived: any;
  let setId: (id: string) => void = () => undefined;
  let resolve: () => void = () => undefined;
  let ready = false;
  const promise = new Promise<void>((r) => { resolve = r; });
  const Sibling = ({ id }: { id: string }) => {
    if (siblingPending && id === 'b') throw never;
    return null;
  };
  const User = React.memo(({ id }: { id: string }) => {
    const [value, model] = useDerivedState(() => {
      if (id === 'b' && !ready) throw promise;
      return models[id]();
    }, [models[id]]);
    derived = model;
    return <i>{value}</i>;
  });
  const App = () => {
    const [id, set] = useState('a');
    setId = set;
    return <React.Suspense fallback="加载中"><User id={id} /><Sibling id={id} /></React.Suspense>;
  };
  const { container } = render(<App />);
  const values = () => [container.querySelector('i')?.textContent, derived()];
  await wait(30);
  act(() => setId('b'));
  await wait(50);
  ready = true;
  resolve();
  await wait(50);
  act(() => setId('a'));
  await wait(500);
  expect(values()).toEqual(['a0', 'a0']);
  derived('edited');
  await wait(50);
  expect(values()).toEqual(['edited', 'edited']);
  models.a('a1');
  await wait(50);
  expect(values()).toEqual(['a1', 'a1']);
});

// 挂起期间依赖先更新，然后直接更新传入的 model，两边的更新都不能丢失
describe.each(switches)('切换依赖时挂起，期间直接更新传入的 model：%s', (_name, change) => {
  const renderRoom = (getModel: (id: string) => any) => {
    const message = glue('m0');
    let ready = false;
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((r) => { resolve = r; });
    let setId: (id: string) => void = () => undefined;
    const Room = ({ id }: { id: string }) => {
      const [value] = useDerivedStateWithModel<string[]>(getModel(id), (prev) => {
        if (id === 'b' && !ready) throw promise;
        return [...prev, message()];
      }, [message, id]);
      return <i>{value.join('，')}</i>;
    };
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      return <React.Suspense fallback="加载中"><Room id={id} /></React.Suspense>;
    };
    const { container } = render(<App />);
    return {
      message,
      change: (id: string) => change(() => setId(id)),
      finish: () => { ready = true; resolve(); },
      text: () => container.querySelector('i')?.textContent,
    };
  };

  const updates: [string, (list: any) => void][] = [
    ['list(...)', (list) => list([...list(), 'S'])],
    ['list(函数)', (list) => list((prev: string[]) => [...prev, 'S'])],
    ['list.silent(...)', (list) => list.silent([...list(), 'S'])],
  ];
  const cases = updates.flatMap(([name, update]) => [
    [name, '切换完成', update, true] as const,
    [name, '放弃切换', update, false] as const,
  ]);

  test.each(cases)('%s，%s后不会丢失更新', async (_update, _end, update, finished) => {
    const list = glue<string[]>([]);
    const room = renderRoom(() => list);
    await wait(30);
    room.change('b');
    await wait(50);
    room.message('m1');
    await wait(50);
    // 不等切换完成，已经写入 model
    expect(list()).toContain('m1');
    update(list);
    await wait(50);
    room.message('m2');
    await wait(50);
    if (finished) room.finish();
    else room.change('a');
    await wait(400);
    // 重新计算可能会重复，但是不能丢失，顺序也不变
    expect(Array.from(new Set(list()))).toEqual(['m0', 'm1', 'S', 'm2']);
    expect(room.text()).toBe(list().join('，'));
  });

  test('同时更换传入的 model 时，之前的 callback 的结果不会写进新的 model', async () => {
    const lists: Record<string, any> = { a: glue<string[]>([]), b: glue<string[]>([]) };
    const room = renderRoom((id) => lists[id]);
    await wait(30);
    room.change('b');
    await wait(50);
    room.message('m1');
    await wait(50);
    expect(lists.b()).toEqual([]);
    room.change('a');
    await wait(400);
    expect(lists.b()).toEqual([]);
    expect(lists.a()).toContain('m1');
    expect(room.text()).toBe(lists.a().join('，'));
  });
});

// 消息列表自己没有挂起，挂起的是当前房间，页面同样不会提交
describe.each(switches)('其他 hook 或者组件挂起时，累积的数据不会丢失更新：%s', (_name, change) => {
  const layouts = ['同一个组件，消息在前', '同一个组件，消息在后', '兄弟组件', '父子组件'];
  const cases = layouts.flatMap((layout) => [[layout, '切换完成', true] as const, [layout, '放弃切换', false] as const]);

  test.each(cases)('%s，%s', async (layout, _end, finished) => {
    const message = glue('m0');
    const list = glue<string[]>([]);
    const room = glue('');
    let ready = false;
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((r) => { resolve = r; });
    let setId: (id: string) => void = () => undefined;
    const useList = () => useDerivedStateWithModel<string[]>(list, (prev) => [...prev, message()], [message])[0];
    const useRoom = (id: string) => useDerivedStateWithModel(room, () => {
      if (id === 'b' && !ready) throw promise;
      return id;
    }, [id])[0];
    const Room = ({ id }: { id: string }) => <b>{useRoom(id)}</b>;
    const List = ({ children }: { children?: React.ReactNode }) => <><i>{useList().join('，')}</i>{children}</>;
    const ListFirst = ({ id }: { id: string }) => {
      const value = useList();
      return <><i>{value.join('，')}</i><b>{useRoom(id)}</b></>;
    };
    const RoomFirst = ({ id }: { id: string }) => {
      const current = useRoom(id);
      return <><i>{useList().join('，')}</i><b>{current}</b></>;
    };
    const contents: Record<string, (id: string) => React.ReactNode> = {
      [layouts[0]]: (id) => <ListFirst id={id} />,
      [layouts[1]]: (id) => <RoomFirst id={id} />,
      [layouts[2]]: (id) => <><List /><Room id={id} /></>,
      [layouts[3]]: (id) => <List><Room id={id} /></List>,
    };
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      return <React.Suspense fallback="加载中">{contents[layout](id)}</React.Suspense>;
    };
    const { container } = render(<App />);
    await wait(30);
    change(() => setId('b'));
    await wait(50);
    message('m1');
    await wait(50);
    message('m2');
    await wait(50);
    list([...list(), 'S']);
    await wait(50);
    message('m3');
    await wait(50);
    if (finished) {
      ready = true;
      resolve();
    } else {
      change(() => setId('a'));
    }
    await wait(400);
    // 重新计算可能会重复，但是不能丢失，顺序也不变
    expect(Array.from(new Set(list()))).toEqual(['m0', 'm1', 'm2', 'S', 'm3']);
    expect(container.querySelector('i')?.textContent).toBe(list().join('，'));
    expect(container.querySelector('b')?.textContent).toBe(finished ? 'b' : 'a');
  });
});

test('切换时抛出的是同一个 model 的请求，期间依赖更新，不会取消请求', async () => {
  const message = glue('m0');
  const list = glue<string[]>([]);
  let setId: (id: string) => void = () => undefined;
  let done: (value: string[]) => void = () => undefined;
  let ready = false;
  let request: Promise<any> | undefined;
  const Room = ({ id }: { id: string }) => {
    const [value] = useDerivedStateWithModel<string[]>(list, (prev) => {
      if (id === 'b' && !ready) {
        if (!request) request = list.race(() => new Promise<string[]>((r) => { done = r; })) as unknown as Promise<any>;
        throw request;
      }
      return [...prev.filter((item) => item !== message()), message()];
    }, [message, id]);
    return <i>{value.join('，')}</i>;
  };
  const App = () => {
    const [id, set] = useState('a');
    setId = set;
    return <React.Suspense fallback={<b>加载中</b>}><Room id={id} /></React.Suspense>;
  };
  const { container } = render(<App />);
  await wait(30);
  act(() => setId('b'));
  await wait(50);
  message('m1');
  await wait(50);
  ready = true;
  done(['历史消息']);
  await wait(400);
  expect(container.querySelector('b')).toBe(null);
  expect(container.querySelector('i')?.textContent).toBe('历史消息，m1');
  expect(list()).toEqual(['历史消息', 'm1']);
});

test('挂起期间依赖更新后马上卸载并清空 model，不会写回之前的数据', async () => {
  const message = glue('m0');
  const list = glue<string[]>([]);
  let setId: (id: string) => void = () => undefined;
  const promise = new Promise<void>(() => undefined);
  const Room = ({ id }: { id: string }) => {
    const [value] = useDerivedStateWithModel<string[]>(list, (prev) => {
      if (id === 'b') throw promise;
      return [...prev, message()];
    }, [message, id]);
    return <i>{value.join('，')}</i>;
  };
  const App = () => {
    const [id, set] = useState('a');
    setId = set;
    if (id === '') return null;
    return <React.Suspense fallback="加载中"><Room id={id} /></React.Suspense>;
  };
  render(<App />);
  await wait(30);
  act(() => setId('b'));
  await wait(50);
  act(() => { message('m1'); });
  act(() => setId(''));
  list.reset();
  await wait(100);
  expect(list()).toEqual([]);
});

test('没有挂起时，依赖更新只通知一次', async () => {
  const message = glue('m0');
  const list = glue<string[]>([]);
  const List = () => <i>{useDerivedStateWithModel<string[]>(list, (prev) => [...prev, message()], [message])[0].join('，')}</i>;
  const { container } = render(<List />);
  await wait(50);
  const onUpdate = jest.fn();
  list.onUpdate(onUpdate);
  message('m1');
  await wait(50);
  message('m2');
  await wait(100);
  expect(container.querySelector('i')?.textContent).toBe('m0，m1，m2');
  expect(onUpdate).toHaveBeenCalledTimes(2);
});

test('挂起期间写入 model 后，依赖变回原值并放弃切换，页面和 model 一致', async () => {
  const models: Record<string, any> = { a: glue('a0'), b: glue('b0') };
  const status = glue('在线');
  const own = glue('');
  let setId: (id: string) => void = () => undefined;
  const promise = new Promise<void>(() => undefined);
  const User = ({ id }: { id: string }) => {
    const [value] = useDerivedStateWithModel(own, () => {
      if (id === 'b') throw promise;
      return `${models[id]()} ${status()}`;
    }, [models[id], status]);
    return <i>{value}</i>;
  };
  const App = () => {
    const [id, set] = useState('a');
    setId = set;
    return <React.Suspense fallback="加载中"><User id={id} /></React.Suspense>;
  };
  const { container } = render(<App />);
  await wait(30);
  act(() => setId('b'));
  await wait(50);
  // 每次只等待微任务，放弃切换前不会重新渲染
  const updates = [() => models.a('a1'), () => status('离线'), () => status('在线'), () => models.a('a0')];
  for (let i = 0; i < updates.length; i += 1) {
    updates[i]();
    // eslint-disable-next-line no-await-in-loop
    await Promise.resolve();
  }
  act(() => setId('a'));
  await wait(400);
  expect(container.querySelector('i')?.textContent).toBe('a0 在线');
  expect(own()).toBe('a0 在线');
});

// React 17 丢弃首次渲染的结果后，渲染时建立的监听还在，使用的是当时的 callback 和依赖
describe.each(['正常', 'StrictMode', '挂起', '报错'])('首次渲染的结果被丢弃后，不会写入 model：%s', (kind) => {
  let spy: jest.SpyInstance;
  const prevent = (e: Event) => e.preventDefault();
  beforeEach(() => {
    spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    window.addEventListener('error', prevent);
  });
  afterEach(() => {
    spy.mockRestore();
    window.removeEventListener('error', prevent);
  });

  // 首次渲染被丢弃，之后恢复正常
  const renderPage = async (Content: React.ComponentType<{ id: string }>) => {
    let ready = kind === '正常' || kind === 'StrictMode';
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((r) => { resolve = r; });
    let setId: (id: string) => void = () => undefined;
    const Page = ({ id }: { id: string }) => {
      // 直接调用，和 hook 在同一个组件中
      const content = Content({ id });
      if (!ready) {
        if (kind === '报错') throw new Error('首次渲染报错');
        throw promise;
      }
      return content as React.ReactElement;
    };
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      if (id === '') return null;
      return <Boundary><React.Suspense fallback="加载中"><Page id={id} /></React.Suspense></Boundary>;
    };
    const Mode = kind === 'StrictMode' ? React.StrictMode : React.Fragment;
    const { container } = render(<Mode><App /></Mode>);
    await wait(30);
    ready = true;
    resolve();
    await wait(30);
    const retry = container.querySelector('button');
    if (retry) act(() => retry.click());
    // React 会间隔一段时间才显示挂起的内容
    await wait(600);
    return { text: () => container.querySelector('i')?.textContent, setId: (id: string) => act(() => setId(id)) };
  };

  test('切换依赖后，不会显示之前的数据', async () => {
    const users: Record<string, any> = { a: glue('张三'), b: glue('李四') };
    const status = glue('在线');
    const own = glue('');
    const { text, setId } = await renderPage(({ id }) => {
      const [value] = useDerivedStateWithModel(own, () => `${users[id]()} ${status()}`, [users[id], status]);
      return <i>{value}</i>;
    });
    expect(text()).toBe('张三 在线');
    setId('b');
    await wait(30);
    status('离线');
    await wait(50);
    expect(text()).toBe('李四 离线');
    expect(own()).toBe('李四 离线');
    users.a('张三改名');
    await wait(50);
    expect(text()).toBe('李四 离线');
    expect(own()).toBe('李四 离线');
  });

  test('卸载并清空 model 后，不会写回', async () => {
    const message = glue('m0');
    const list = glue<string[]>([]);
    const { setId } = await renderPage(() => {
      const [value] = useDerivedStateWithModel<string[]>(list, (prev) => [...prev, message()], [message]);
      return <i>{value.join('，')}</i>;
    });
    setId('');
    await wait(30);
    list.reset();
    message('m1');
    await wait(50);
    expect(list()).toEqual([]);
  });
});

// 不使用 act：React 18 要过一会才渲染，而且不会马上显示 fallback
const plain = (fn: () => void) => fn();
const transition: typeof plain = (React as any).startTransition ?? plain;
test.each([
  ['普通更新', plain, plain],
  ['transition 中切换', transition, plain],
  ['transition 中切换和更新依赖', transition, transition],
])('切换挂起，还没有显示 fallback 时，不会丢失依赖的更新：%s', async (_name, change, update) => {
  const message = glue('m0');
  const list = glue<string[]>([]);
  let ready = false;
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((r) => { resolve = r; });
  let setId: (id: string) => void = () => undefined;
  const Room = ({ id }: { id: string }) => {
    const [value] = useDerivedStateWithModel<string[]>(list, (prev) => {
      if (id === 'b' && !ready) throw promise;
      return [...prev, message()];
    }, [message, id]);
    return <i>{value.join('，')}</i>;
  };
  const App = () => {
    const [id, set] = useState('a');
    setId = set;
    return <React.Suspense fallback="加载中"><Room id={id} /></React.Suspense>;
  };
  const { container } = render(<App />);
  // 离上一次显示内容超过一定时间后，React 19 才会马上处理挂起
  await wait(600);
  change(() => setId('b'));
  await wait(100);
  update(() => { message('m1'); });
  await wait(100);
  update(() => { message('m2'); });
  await wait(100);
  list([...list(), 'S']);
  await wait(50);
  ready = true;
  resolve();
  await wait(800);
  // 重新计算可能会重复，但是不能丢失
  expect(Array.from(new Set(list()))).toEqual(['m0', 'm1', 'm2', 'S']);
  expect(container.querySelector('i')?.textContent).toBe(list().join('，'));
});

// React 18 移除已经隐藏的组件时，useEffect 的 cleanup 可能要过一会才执行
test.each([
  ['自己挂起，普通更新', true, plain],
  ['自己挂起，transition', true, transition],
  ['兄弟组件挂起，普通更新', false, plain],
  ['兄弟组件挂起，transition', false, transition],
])('挂起时离开页面并清空 model，之后依赖更新，不会写入：%s', async (_name, self, change) => {
  const message = glue('m0');
  const list = glue<string[]>([]);
  let setId: (id: string) => void = () => undefined;
  const promise = new Promise<void>(() => undefined);
  const Pending = ({ id }: { id: string }) => {
    if (!self && id === 'b') throw promise;
    return null;
  };
  const Room = ({ id }: { id: string }) => {
    const [value] = useDerivedStateWithModel<string[]>(list, (prev) => {
      if (self && id === 'b') throw promise;
      return [...prev, message()];
    }, self ? [message, id] : [message]);
    return <i>{value.join('，')}</i>;
  };
  const App = () => {
    const [id, set] = useState('a');
    setId = set;
    useLayoutEffect(() => {
      if (id !== '') return;
      list.reset();
      // 提交的耗时较长时，React 会延后执行 useEffect 的 cleanup
      const start = performance.now();
      while (performance.now() - start < 20);
      Promise.resolve().then(() => { message('m1'); });
    }, [id]);
    if (id === '') return null;
    return <React.Suspense fallback="加载中"><Room id={id} /><Pending id={id} /></React.Suspense>;
  };
  render(<App />);
  await wait(30);
  act(() => setId('b'));
  await wait(50);
  change(() => setId(''));
  await wait(100);
  expect(message()).toBe('m1');
  expect(list()).toEqual([]);
});

test('依赖更新后又设置相同的 state，不会重复通知', async () => {
  const message = glue('m0');
  const list = glue<string[]>([]);
  let setValue: (value: number) => void = () => undefined;
  const List = () => {
    const [, set] = useState(0);
    setValue = set;
    return <i>{useDerivedStateWithModel<string[]>(list, (prev) => [...prev, message()], [message])[0].join('，')}</i>;
  };
  const { container } = render(<List />);
  await wait(50);
  const onUpdate = jest.fn();
  list.onUpdate(onUpdate);
  for (let i = 1; i < 4; i += 1) {
    flushSync(() => { message(`m${i}`); });
    // React 会再执行一次组件，但是不提交
    flushSync(() => setValue(0));
    // eslint-disable-next-line no-await-in-loop
    await wait(30);
  }
  expect(container.querySelector('i')?.textContent).toBe('m0，m1，m2，m3');
  expect(onUpdate).toHaveBeenCalledTimes(3);
});

test('更新策略是 merge 时，挂起期间每次依赖更新只通知一次', async () => {
  const status = glue('在线');
  const user = glue<Record<string, any>>({ name: '张三' });
  user.config({ updatePolicy: 'merge' } as any);
  const promise = new Promise<void>(() => undefined);
  let setId: (id: string) => void = () => undefined;
  const User = ({ id }: { id: string }) => {
    const [value] = useDerivedStateWithModel<Record<string, any>>(user, () => {
      if (id === 'b') throw promise;
      return { status: status() };
    }, [status, id]);
    return <i>{`${value.name} ${value.status}`}</i>;
  };
  const App = () => {
    const [id, set] = useState('a');
    setId = set;
    return <React.Suspense fallback="加载中"><User id={id} /></React.Suspense>;
  };
  render(<App />);
  await wait(50);
  act(() => setId('b'));
  await wait(50);
  const onChange = jest.fn();
  user.onChange(onChange);
  status('离线');
  await wait(50);
  expect(user()).toEqual({ name: '张三', status: '离线' });
  expect(onChange).toHaveBeenCalledTimes(1);
});

// https://github.com/ZhouYK/femo/issues/128
describe.each<[string, (callback: () => void) => void]>([
  ['普通切换', batchedUpdates],
  ...((React as any).startTransition ? [['transition', (React as any).startTransition] as [string, any]] : []),
])('依赖更新和切换在同一批，切换后挂起：%s', (name, batch) => {
  const renderRoom = async (getModel: (id: string) => any) => {
    const message = glue('m0');
    let ready = false;
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((r) => { resolve = r; });
    let setId: (id: string) => void = () => undefined;
    let refresh: (value: any) => void = () => undefined;
    const Room = ({ id }: { id: string }) => {
      const [value] = useDerivedStateWithModel<string[]>(getModel(id), (prev) => {
        if (id === 'b' && !ready) throw promise;
        return [...prev, message()];
      }, [message, id]);
      return <i>{value.join('，')}</i>;
    };
    const App = () => {
      const [id, set] = useState('a');
      [, refresh] = useState<any>();
      setId = set;
      return <React.Suspense fallback="加载中"><Room id={id} /></React.Suspense>;
    };
    const { container } = render(<App />);
    await wait(50);
    return {
      message,
      setId: (id: string) => setId(id),
      refresh: () => refresh({}),
      finish: async (finished: boolean) => {
        if (finished) {
          ready = true;
          resolve();
        } else setId('a');
        await wait(500);
      },
      text: () => container.querySelector('i')?.textContent,
    };
  };

  const cases = ['先更新依赖', '先切换'].flatMap((order) => [true, false].flatMap((finished) => [0, 1, 2].map((count) => (
    [order, finished ? '切换完成' : '放弃切换', count, finished] as const
  ))));
  test.each(cases)('%s，%s，挂起期间更新 %s 次，不会丢失更新', async (order, _end, count, finished) => {
    const list = glue<string[]>([]);
    const room = await renderRoom(() => list);
    batch(() => {
      if (order === '先切换') room.setId('b');
      room.message('m1');
      if (order === '先更新依赖') room.setId('b');
    });
    await wait(50);
    const expected = ['m0', 'm1'];
    for (let i = 2; i < count + 2; i += 1) {
      room.message(`m${i}`);
      expected.push(`m${i}`);
      // eslint-disable-next-line no-await-in-loop
      await wait(30);
    }
    await room.finish(finished);
    // 挂起期间更新过时，恢复后重新计算可能会重复，但是不能丢失。React 17 没有更新过也会重复
    expect(Array.from(new Set(list()))).toEqual(expected);
    if (!count && reactMajor > 17) expect(list()).toEqual(expected);
    expect(room.text()).toBe(list().join('，'));
  });

  test.each([['马上更新依赖', false], ['重新渲染后再更新依赖', true]])('挂起期间用 silent 更新 model，%s，不会覆盖', async (_when, rerender) => {
    const list = glue<string[]>([]);
    const room = await renderRoom(() => list);
    batch(() => {
      room.message('m1');
      room.setId('b');
    });
    await wait(50);
    list.silent([...list(), 'S']);
    if (rerender) {
      room.refresh();
      await wait(50);
    }
    room.message('m2');
    await wait(50);
    await room.finish(true);
    expect(list()).toEqual(expect.arrayContaining(['m0', 'S', 'm2']));
    expect(room.text()).toBe(list().join('，'));
  });

  // transition 挂起时，之前的页面会重新渲染并计算，所以清空后仍然会有记录
  (name === 'transition' ? test.skip : test)('挂起期间清空 model，再更新依赖，之前的记录不会恢复', async () => {
    const empty: string[] = [];
    const list = glue<string[]>(empty);
    const room = await renderRoom(() => list);
    list(empty);
    await wait(50);
    batch(() => room.setId('b'));
    await wait(50);
    room.message('m1');
    await wait(50);
    list(empty);
    await wait(50);
    room.message('m2');
    await wait(50);
    expect(Array.from(new Set(list()))).toEqual(['m2']);
    await room.finish(true);
    expect(Array.from(new Set(list()))).toEqual(['m2']);
  });

  test('没有切换时，同一批中多次更新依赖，仍然只计算最后一次', async () => {
    const list = glue<string[]>([]);
    const room = await renderRoom(() => list);
    batch(() => {
      room.message('m1');
      room.message('m2');
    });
    await wait(50);
    expect(list()).toEqual(['m0', 'm2']);
  });

  test('切换前已经提交的更新，清空 model 后不会恢复', async () => {
    const empty: string[] = [];
    const list = glue<string[]>(empty);
    const room = await renderRoom(() => list);
    list(empty);
    await wait(50);
    room.message('m1');
    await wait(50);
    expect(list()).toEqual(['m1']);
    list(empty);
    await wait(50);
    batch(() => room.setId('b'));
    await wait(50);
    room.message('m2');
    await wait(50);
    await room.finish(true);
    expect(Array.from(new Set(list()))).toEqual(['m2']);
  });

  // a 和 c 使用同一个 model，中间经过 b 时，b 的数据不能写进 a 的 model
  test.each([
    ['b 挂起', false, false],
    ['b 挂起，期间更新 b 的 model', false, true],
    ['b 计算成功，兄弟组件挂起', true, false],
  ])('没有切换完成时继续切换，换回之前的 model：%s', async (_when, computed, update) => {
    const message = glue('m0');
    const list = glue<string[]>([]);
    const other = glue<string[]>(['其他数据']);
    let ready = false;
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((r) => { resolve = r; });
    let setId: (id: string) => void = () => undefined;
    const Room = ({ id }: { id: string }) => {
      const [value] = useDerivedStateWithModel<string[]>(id === 'b' ? other : list, (prev) => {
        if (!ready && (id === 'c' || (id === 'b' && !computed))) throw promise;
        return [...prev, message()];
      }, [message, id]);
      return <i>{value.join('，')}</i>;
    };
    const Sibling = ({ id }: { id: string }) => {
      if (id === 'b' && !ready) throw promise;
      return null;
    };
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      return <React.Suspense fallback="加载中"><Room id={id} /><Sibling id={id} /></React.Suspense>;
    };
    const { container } = render(<App />);
    await wait(50);
    batch(() => {
      message('m1');
      setId('b');
    });
    await wait(50);
    if (update) other(['其他数据', '更新']);
    await wait(30);
    batch(() => setId('c'));
    await wait(50);
    message('m2');
    await wait(50);
    ready = true;
    resolve();
    await wait(500);
    // React 17 中 b 计算成功时会丢失 m1，和之前一样
    expect(Array.from(new Set(list()))).toEqual(computed && reactMajor < 18 ? ['m0', 'm2'] : ['m0', 'm1', 'm2']);
    expect(container.querySelector('i')?.textContent).toBe(list().join('，'));
  });

  test.each([['空字符串', '' as any], ['相同的数组', [] as any]])('没有切换完成时继续切换，两个 model 的数据相等，不会写进其他 model 的结果：%s', async (_when, initial) => {
    const message = glue('m0');
    const list = glue<any>(initial);
    const other = glue<any>(initial);
    let ready = false;
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((r) => { resolve = r; });
    let setId: (id: string) => void = () => undefined;
    const Room = ({ id }: { id: string }) => {
      const [value] = useDerivedStateWithModel<any>(id === 'b' ? other : list, (prev) => {
        if (!ready && id === 'c') throw promise;
        return prev.concat(`${id}:${message()};`);
      }, [message, id], false);
      return <i>{String(value)}</i>;
    };
    const Sibling = ({ id }: { id: string }) => {
      if (id === 'b' && !ready) throw promise;
      return null;
    };
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      return <React.Suspense fallback="加载中"><Room id={id} /><Sibling id={id} /></React.Suspense>;
    };
    const { container } = render(<App />);
    await wait(50);
    batch(() => setId('b'));
    await wait(50);
    message('m1');
    await wait(50);
    batch(() => setId('c'));
    await wait(50);
    message('m2');
    await wait(50);
    ready = true;
    resolve();
    await wait(500);
    expect(String(list())).not.toContain('b:m1');
    expect(String(list())).toContain('c:m2');
    expect(container.querySelector('i')?.textContent).toBe(String(list()));
  });

  test.each([['切换完成', true], ['放弃切换', false]])('挂起期间依赖更新，callback 再次抛出，不会重复，%s', async (_end, finished) => {
    const message = glue('m0');
    const user = glue('正常');
    const list = glue<string[]>([]);
    let ready = false;
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((r) => { resolve = r; });
    let userReady = false;
    let resolveUser: () => void = () => undefined;
    const userPromise = new Promise<void>((r) => { resolveUser = r; });
    let setId: (id: string) => void = () => undefined;
    const Room = ({ id }: { id: string }) => {
      const [value] = useDerivedStateWithModel<string[]>(list, (prev) => {
        if (id === 'b' && !ready) throw promise;
        if (user() === '加载' && !userReady) throw userPromise;
        return [...prev, message()];
      }, [message, user, id]);
      return <i>{value.join('，')}</i>;
    };
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      return <React.Suspense fallback="加载中"><Room id={id} /></React.Suspense>;
    };
    const { container } = render(<App />);
    await wait(50);
    batch(() => {
      message('m1');
      setId('b');
    });
    await wait(50);
    // callback 抛出的 promise 会从更新的地方抛出
    expect(() => user('加载')).toThrow();
    await wait(50);
    if (!finished) setId('a');
    ready = true;
    userReady = true;
    resolveUser();
    resolve();
    await wait(500);
    // React 17 中会重复，和之前一样
    expect(list()).toEqual(reactMajor > 17 ? ['m0', 'm1'] : ['m0', 'm1', 'm1']);
    expect(container.querySelector('i')?.textContent).toBe(list().join('，'));
  });

  // React 17 中仍然会写进去：https://github.com/ZhouYK/femo/issues/127
  (reactMajor > 17 ? test : test.skip)('同时更换传入的 model，不会把之前的 model 的数据写进新的 model', async () => {
    const lists: Record<string, any> = { a: glue<string[]>([]), b: glue<string[]>([]) };
    const room = await renderRoom((id) => lists[id]);
    batch(() => {
      room.message('m1');
      room.setId('b');
    });
    await wait(50);
    room.message('m2');
    await wait(50);
    await room.finish(true);
    expect(lists.b()).not.toContain('m0');
    expect(lists.b()).toContain('m2');
    expect(room.text()).toBe(lists.b().join('，'));
  });
});
