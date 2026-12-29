import React, { useEffect, useLayoutEffect, useState } from 'react';
import { glue, useDerivedState, useDerivedStateWithModel } from '../../src';
import { modelToCallbacksMap } from '../../src/core/unsubscribe';
import { act, reactMajor, render } from '../utils/react';

const wait = (time: number) => new Promise((resolve) => { setTimeout(resolve, time); });

type Hook = (callback: () => any, deps: any[]) => any;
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
  test.each(clears)('在外层的 %s 中清空之前的 model，不会执行之前的 callback', async (_effect, useClear) => {
    const models = createModels();
    const calls: string[] = [];
    let setId: (id: string) => void = () => undefined;
    let finish: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => { finish = resolve; });
    const User = ({ id }: { id: string }) => (
      <i>{useDerived(() => {
        calls.push(id);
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
    calls.length = 0;
    act(() => setId('b'));
    await wait(30);
    expect(container.textContent).toContain('加载中');
    expect(calls).not.toContain('a');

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

  test('依赖同一个 model 和 id，在 callback 中抛出请求时，只请求一次', async () => {
    const user = glue<any>({ id: 1, name: '用户1' });
    const requests: number[] = [];
    const rejected = jest.fn();
    const pending: Record<number, Promise<void>> = {};
    const load = (id: number) => {
      if (!pending[id]) {
        requests.push(id);
        pending[id] = wait(20).then(() => {
          delete pending[id];
          user({ id, name: `用户${id}` });
        });
        pending[id].catch(rejected);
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
    expect(requests).toEqual([2]);
    expect(rejected).not.toHaveBeenCalled();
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
