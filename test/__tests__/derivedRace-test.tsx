import * as React from 'react';
import { StrictMode, Suspense, useEffect, useState } from 'react';
import { glue, GlueConflictPolicy, isRaceError, useDerivedStateWithModel, useModel } from '../../src';
import { act, reactMajor, render } from '../utils/react';

const wait = (time = 20) => new Promise<void>((resolve) => { setTimeout(resolve, time); });
// 手动结束的请求，不依赖时间
const defer = () => {
  let resolve: (value: any) => void = () => undefined;
  const promise = new Promise<any>((r) => { resolve = r; });
  return { promise, resolve };
};
// Suspense 恢复显示的时间由 React 决定
const waitForText = async (container: HTMLElement, text: string) => {
  const deadline = Date.now() + 2000;
  // eslint-disable-next-line no-await-in-loop
  while (container.textContent !== text && Date.now() < deadline) await wait();
  expect(container.textContent).toBe(text);
};
const settle = (promise: Promise<any>) => promise.then(() => 'fulfilled', (e) => (isRaceError(e) ? 'superseded' : 'failed'));

type Policy = 'replace' | 'merge';

// useDerivedStateWithModel 写回 model 时，不能取消 useModel 在同一次渲染中自动发出的请求。数据没有变化时，不取消任何请求
describe.each<Policy>(['replace', 'merge'])('derived hook does not supersede requests with %s policy', (policy) => {
  const setup = (initState: any) => {
    const model = glue<any>(initState);
    model.config({ updatePolicy: GlueConflictPolicy[policy] });
    return model;
  };

  const callbacks: [string, (list: number[]) => number[], boolean?][] = [
    ['new result', (list) => list.filter((n) => n > 1)],
    ['same result', (list) => list],
    ['callWhenInitial is false', (list) => list, false],
  ];
  // 传入的可以是组件外的 model，也可以是 useModel 返回的
  [false, true].forEach((cloned) => {
    const suffix = cloned ? ', cloned model' : '';

    callbacks.forEach(([name, callback, callWhenInitial]) => {
      test(`first render, ${name}${suffix}`, async () => {
        const model = setup([]);
        const request = defer();
        const status: boolean[] = [];
        const App = () => {
          const [, clonedModel, { loading, successful }] = useModel<number[]>(model, () => request.promise, []);
          const [list] = useDerivedStateWithModel<number[]>(cloned ? clonedModel : model, callback, [], callWhenInitial);
          status.push(loading);
          return <>{JSON.stringify([list, loading, successful])}</>;
        };
        const { container } = render(<App />);
        await wait();
        expect(container.textContent).toBe('[[],true,false]');
        request.resolve([2, 3]);
        await wait();
        expect(container.textContent).toBe('[[2,3],false,true]');
        expect(model()).toEqual([2, 3]);
        // 期间 loading 没有提前结束
        expect(status.slice(status.indexOf(true), status.lastIndexOf(true) + 1)).not.toContain(false);
      });
    });

    test(`dependency shared with the service${suffix}`, async () => {
      const model = setup([]);
      const requests = [1, 2].map(() => defer());
      let setPage: (page: number) => void = () => undefined;
      const App = () => {
        const [page, set] = useState(1);
        setPage = set;
        const [, clonedModel, { loading }] = useModel<number[]>(model, () => requests[page - 1].promise, [page]);
        const [list] = useDerivedStateWithModel<number[]>(cloned ? clonedModel : model, (l) => l.slice(), [page]);
        return <>{JSON.stringify([list, loading])}</>;
      };
      const { container } = render(<App />);
      requests[0].resolve([1]);
      await wait();
      expect(container.textContent).toBe('[[1],false]');
      act(() => setPage(2));
      await wait();
      expect(container.textContent).toBe('[[1],true]');
      requests[1].resolve([2]);
      await wait();
      expect(container.textContent).toBe('[[2],false]');
    });

    // 写回的数据已经执行过 reducer，再次执行会得到新的对象，派生 hook 之间会一直互相通知
    test(`reducer returns a new object every time${suffix}`, async () => {
      const model = glue<any, any>((state: any, data: any) => ({ ...state, ...data }), { v: 0 });
      model.config({ updatePolicy: GlueConflictPolicy[policy] });
      let rendered = 0;
      const Row = ({ m }: { m: any }) => {
        rendered += 1;
        // 避免用例失败时一直渲染
        if (rendered > 100) throw new Error('infinite updates');
        return <>{useDerivedStateWithModel<any>(m, (s) => s, [])[0].v}</>;
      };
      const App = () => {
        const [, clonedModel] = useModel<any>(model);
        const m = cloned ? clonedModel : model;
        return <><Row m={m} /><Row m={m} /></>;
      };
      const { container } = render(<App />);
      await wait();
      act(() => { model({ v: 1 }); });
      await wait();
      expect(container.textContent).toBe('11');
      expect(model()).toEqual({ v: 1 });
      expect(rendered).toBeLessThan(20);
    });

    test(`updates are received after effects are executed again${suffix}`, async () => {
      const model = setup('a');
      const App = () => {
        const [, clonedModel] = useModel<string>(model);
        return <Child m={cloned ? clonedModel : model} />;
      };
      const Child = React.memo(({ m }: { m: any }) => <>{useDerivedStateWithModel<string>(m, (s) => s, [])[0]}</>);
      const { Activity } = React as any;
      let setMode: (mode: string) => void = () => undefined;
      const Root = () => {
        const [mode, set] = useState('visible');
        setMode = set;
        return Activity ? <Activity mode={mode}><App /></Activity> : <App />;
      };
      const { container } = render(<StrictMode><Root /></StrictMode>);
      await wait();
      act(() => setMode('hidden'));
      act(() => setMode('visible'));
      await wait();
      act(() => { model('b'); });
      await wait();
      expect(container.textContent).toBe('b');
    });
  });

  ['before', 'after'].forEach((order) => {
    test(`request sent by a sibling rendered ${order} the derived hook`, async () => {
      const model = setup([]);
      const requests = [1, 2].map(() => defer());
      let setPage: (page: number) => void = () => undefined;
      const Loader = ({ page }: { page: number }) => {
        useModel<number[]>(model, () => requests[page - 1].promise, [page]);
        return null;
      };
      const List = ({ page }: { page: number }) => (
        <>{useDerivedStateWithModel<any[]>(model, () => [`pending${page}`], [page])[0].join()}</>
      );
      const App = () => {
        const [page, set] = useState(1);
        setPage = set;
        const loader = <Loader page={page} />;
        return <>{order === 'before' && loader}<List page={page} />{order === 'after' && loader}</>;
      };
      const { container } = render(<App />);
      await wait();
      expect(container.textContent).toBe('pending1');
      requests[0].resolve([1]);
      await wait();
      expect(container.textContent).toBe('1');
      act(() => setPage(2));
      await wait();
      expect(container.textContent).toBe('pending2');
      requests[1].resolve([2]);
      await wait();
      expect(container.textContent).toBe('2');
    });
  });

  // 加载数据的组件挂起，还没有提交。React 17 中，组件挂起时 model 更新会无限渲染（femo#103）
  (reactMajor > 17 ? test : test.skip)('request sent by a suspended component', async () => {
    const model = setup('init');
    const request = defer();
    const Loader = () => <>{useModel<string>(model, () => request.promise, [], { suspense: { key: `derivedRace-${policy}` } })[0]}</>;
    const Derived = () => <>{useDerivedStateWithModel<string>(model, () => 'pending', [])[0]}</>;
    const { container } = render(<><Suspense fallback="fallback"><Loader /></Suspense>|<Derived /></>);
    await wait();
    expect(container.textContent).toBe('fallback|pending');
    request.resolve('data');
    await waitForText(container, 'data|data');
  });

  test('request sent right after another update', async () => {
    const model = setup({ page: 0 });
    const request = defer();
    const App = () => <>{useDerivedStateWithModel<any>(model, (s) => s, [], false)[0].page}</>;
    const { container } = render(<App />);
    await wait();
    let result: Promise<string> | undefined;
    act(() => {
      model({ page: 1 });
      result = settle(model.race(request.promise));
    });
    await wait();
    expect(container.textContent).toBe('1');
    request.resolve({ page: 2 });
    expect(await result).toBe('fulfilled');
    await wait();
    expect(container.textContent).toBe('2');
  });

  // 组件外的 model 被包装多次
  test('model returned by nested hooks', async () => {
    const model = setup('init');
    const App = () => {
      const [, model1] = useModel<string>(model);
      const [, model2] = useModel<string>(model1);
      return <Child m={model2} />;
    };
    const Child = React.memo(({ m }: { m: any }) => <>{useDerivedStateWithModel<string>(m, (s) => s, [])[0]}</>);
    const { container } = render(<App />);
    await wait();
    act(() => { model('other'); });
    await wait();
    expect(container.textContent).toBe('other');
  });

  // 依赖中有 model 自己时，请求返回的数据也会被计算
  test('model in its own dependencies', async () => {
    const model = setup([]);
    const request = defer();
    const App = () => {
      useModel<number[]>(model, () => request.promise, []);
      const [list] = useDerivedStateWithModel<number[]>(model, (l) => (l.includes(1) ? l.filter((n) => n > 1) : l), [model]);
      return <>{list.join()}</>;
    };
    const { container } = render(<App />);
    await wait();
    request.resolve([1, 2, 3]);
    await wait();
    expect(container.textContent).toBe('2,3');
    expect(model()).toEqual([2, 3]);
  });

  // 两个 hook 的结果冲突时，不能一直互相写回
  test('model in its own dependencies, conflicting results', async () => {
    const model = setup('a');
    let rendered = 0;
    const Select = ({ options }: { options: string[] }) => {
      rendered += 1;
      if (rendered > 100) throw new Error('infinite updates');
      return <>{useDerivedStateWithModel<string>(model, (s) => (options.includes(s) ? s : options[0]), [model])[0]}</>;
    };
    const options1 = ['a', 'b'];
    const options2 = ['c', 'd'];
    render(<><Select options={options1} /><Select options={options2} /></>);
    await wait(50);
    expect(rendered).toBeLessThan(20);
  });

  // 在 model 的 onChange 中请求其他 model
  test('request sent in onChange is kept when the result does not change', async () => {
    const query = setup('');
    const list = setup(['init']);
    const request = defer();
    const results: Promise<string>[] = [];
    query.onChange(() => { results.push(settle(list.race(request.promise))); });
    const App = () => <>{useDerivedStateWithModel<string>(query, (s) => s, [], false)[0]}</>;
    render(<App />);
    await wait();
    act(() => { query.race('a'); });
    await wait();
    request.resolve(['a']);
    expect(await Promise.all(results)).toEqual(['fulfilled']);
    expect(list()).toEqual(['a']);
  });

  test('request is kept when a listener throws during the derived write', async () => {
    const model = setup('init');
    const request = defer();
    let thrown = false;
    model.onChange(() => {
      if (thrown) return;
      thrown = true;
      throw new Error('listener');
    });
    const App = () => {
      useModel<string>(model, () => request.promise, []);
      return <>{useDerivedStateWithModel<string>(model, () => 'derived', [])[0]}</>;
    };
    class Boundary extends React.Component<{ children: any }, { failed: boolean }> {
      state = { failed: false };
      static getDerivedStateFromError() { return { failed: true }; }
      render() { return this.state.failed ? 'failed' : this.props.children; }
    }
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { container } = render(<Boundary><App /></Boundary>);
    await wait();
    spy.mockRestore();
    expect(thrown).toBe(true);
    expect(container.textContent).toBe('failed');
    request.resolve('data');
    await wait();
    expect(model()).toBe('data');
  });

  test('updates in callbacks of the derived write still supersede requests', async () => {
    const other = setup({ n: 0 });
    const model = setup(0);
    const request = defer();
    model.onChange((n: number) => { other.race({ n }); });
    let setN: (n: number) => void = () => undefined;
    const App = () => {
      const [n, set] = useState(0);
      setN = set;
      return <>{useDerivedStateWithModel<number>(model, () => n, [n])[0]}</>;
    };
    render(<App />);
    await wait();
    const result = settle(other.race(request.promise));
    act(() => setN(1));
    await wait();
    expect(other()).toEqual({ n: 1 });
    request.resolve({ n: 5 });
    await wait();
    if (policy === 'replace') {
      expect(await result).toBe('superseded');
      expect(other()).toEqual({ n: 1 });
    }
  });
});

// 只返回部分字段时，仍然需要合并
test('derived result is merged with merge policy', async () => {
  const model = glue<any>({ a: 1, b: 1 });
  model.config({ updatePolicy: GlueConflictPolicy.merge });
  let setB: (b: number) => void = () => undefined;
  const App = () => {
    const [b, set] = useState(1);
    setB = set;
    return <>{useDerivedStateWithModel<any>(model, () => ({ b }), [b])[0].b}</>;
  };
  render(<App />);
  await wait();
  act(() => setB(2));
  await wait();
  expect(model()).toEqual({ a: 1, b: 2 });
});

// suspense.persist 切换依赖时，组件会挂起
(reactMajor > 17 ? test : test.skip)('request sent by a suspended component when the dependency is updated', async () => {
  const model = glue('init');
  const requests = [1, 2].map(() => defer());
  const Loader = ({ id }: { id: number }) => (
    <>{useModel<string>(model, () => requests[id - 1].promise, [id], { suspense: { key: 'derivedRace-persist', persist: true } })[0]}</>
  );
  const Derived = ({ id }: { id: number }) => <>{useDerivedStateWithModel<string>(model, () => `pending${id}`, [id])[0]}</>;
  const App = ({ id }: { id: number }) => <><Suspense fallback="fallback"><Loader id={id} /></Suspense>|<Derived id={id} /></>;
  const { container, rerender } = render(<App id={1} />);
  requests[0].resolve('data1');
  await waitForText(container, 'data1|data1');
  rerender(<App id={2} />);
  await wait();
  requests[1].resolve('data2');
  await waitForText(container, 'data2|data2');
  expect(model()).toBe('data2');
});

// 依赖更新之前的请求，返回后不能覆盖新的结果
describe('request sent before the dependency is updated is superseded', () => {
  [false, true].forEach((cloned) => {
    test(cloned ? 'cloned model' : 'model', async () => {
      const form = glue<any>({ id: 0 });
      const request = defer();
      let setRecord: (record: any) => void = () => undefined;
      let save: () => Promise<any> = () => Promise.resolve();
      const App = () => {
        const [record, set] = useState<any>({ id: 1 });
        setRecord = set;
        const [, clonedForm, { service, loading, successful }] = useModel<any>(form, () => request.promise, [], { autoLoad: false });
        save = service as any;
        const [data] = useDerivedStateWithModel<any>(cloned ? clonedForm : form, () => record, [record]);
        return <>{JSON.stringify([data.id, loading, successful])}</>;
      };
      const { container } = render(<App />);
      await wait();
      let result: Promise<string> | undefined;
      act(() => { result = settle(save()); });
      await wait();
      expect(container.textContent).toBe('[1,true,false]');
      act(() => setRecord({ id: 2 }));
      await wait();
      request.resolve({ id: 1, saved: true });
      expect(await result).toBe('superseded');
      await wait();
      expect(container.textContent).toBe('[2,false,false]');
      expect(form()).toEqual({ id: 2 });
    });
  });

  const Derived = ({ model, id }: { model: any; id: number }) => (
    <>{useDerivedStateWithModel<string>(model, () => `record${id}`, [id])[0]}</>
  );
  // 切换 id 之后，之前的请求才返回
  const switchAndResolve = async (App: React.FC<{ id: number }>, model: any, request: ReturnType<typeof defer>, send?: () => void) => {
    const { container, rerender } = render(<App id={1} />);
    await wait();
    if (send) act(send);
    await wait();
    rerender(<App id={2} />);
    await wait();
    request.resolve('outdated');
    await wait();
    expect(container.textContent).toBe('record2');
    expect(model()).toBe('record2');
  };

  test('sent automatically by useModel in a previous render', async () => {
    const model = glue('init');
    const request = defer();
    const App = ({ id }: { id: number }) => {
      useModel<string>(model, () => request.promise, []);
      return <Derived model={model} id={id} />;
    };
    await switchAndResolve(App, model, request);
  });

  // 以下情况，派生 hook 所在的组件在请求发出后没有重新渲染
  test('sent twice', async () => {
    const model = glue('init');
    const requests = [defer(), defer()];
    let count = 0;
    let send: () => void = () => undefined;
    const App = ({ id }: { id: number }) => {
      const [, , { service }] = useModel<string>(model, () => {
        count += 1;
        return requests[count - 1].promise;
      }, [], { autoLoad: false });
      send = () => { settle((service as any)()); };
      return <Derived model={model} id={id} />;
    };
    await switchAndResolve(App, model, requests[1], () => { send(); send(); });
    expect(count).toBe(2);
  });

  test('sent by another component', async () => {
    const model = glue('init');
    const request = defer();
    let send: () => void = () => undefined;
    const Button = () => {
      const [, , { service }] = useModel<string>(model, () => request.promise, [], { autoLoad: false });
      send = () => { settle((service as any)()); };
      return null;
    };
    const App = ({ id }: { id: number }) => <><Button /><Derived model={model} id={id} /></>;
    await switchAndResolve(App, model, request, () => send());
  });

  test('sent outside of components', async () => {
    const model = glue('init');
    const request = defer();
    const App = ({ id }: { id: number }) => <Derived model={model} id={id} />;
    await switchAndResolve(App, model, request, () => { settle(model.race(request.promise)); });
  });

  test('sent in useEffect', async () => {
    const model = glue('init');
    const request = defer();
    const App = ({ id }: { id: number }) => {
      const [data] = useDerivedStateWithModel<string>(model, () => `record${id}`, [id]);
      useEffect(() => { if (id === 1) settle(model.race(request.promise)); }, [id]);
      return <>{data}</>;
    };
    await switchAndResolve(App, model, request);
  });

  test('sent before the component is mounted again', async () => {
    const model = glue('init');
    const request = defer();
    const App = ({ id }: { id: number }) => <Derived key={id} model={model} id={id} />;
    await switchAndResolve(App, model, request, () => { settle(model.race(request.promise)); });
  });

  // 挂载时数据没有变化，之前的请求也和现在的页面无关
  test('sent before the component is mounted again, same result', async () => {
    const empty = { id: 0 };
    const form = glue<any>(empty);
    const request = defer();
    const Form = ({ id }: { id: number }) => {
      const [data] = useDerivedStateWithModel<any>(form, () => empty, [id]);
      useEffect(() => { if (id) settle(form.race(request.promise)); }, [id]);
      return <>{data.id}</>;
    };
    const App = ({ id }: { id?: number }) => (id === undefined ? null : <Form id={id} />);
    const { container, rerender } = render(<App id={1} />);
    await wait();
    rerender(<App />);
    await wait();
    rerender(<App id={0} />);
    await wait();
    request.resolve({ id: 1 });
    await wait();
    expect(container.textContent).toBe('0');
    expect(form()).toBe(empty);
  });

  test('sent before switching back to the model, same result', async () => {
    const models = [glue('init1'), glue('init2')];
    const request = defer();
    const App = ({ id }: { id: number }) => <Derived model={models[id - 1]} id={id} />;
    const { container, rerender } = render(<App id={1} />);
    await wait();
    act(() => { settle(models[0].race(request.promise)); });
    rerender(<App id={2} />);
    await wait();
    rerender(<App id={1} />);
    await wait();
    request.resolve('outdated');
    await wait();
    expect(container.textContent).toBe('record1');
    expect(models[0]()).toBe('record1');
  });

  // 自动发出请求的渲染没有提交，不能一直当作是为新的数据发出的
  const { startTransition, Activity } = React as any;
  (startTransition ? test : test.skip)('sent automatically in an abandoned transition', async () => {
    const model = glue('init');
    const request = defer();
    const Loader = () => <>{useModel<string>(model, () => request.promise, [])[0]}</>;
    const Pending = () => { throw new Promise(() => undefined); };
    let setPage: (page: number) => void = () => undefined;
    const Page = () => {
      const [page, set] = useState(1);
      setPage = set;
      return <Suspense fallback="fallback">{page === 1 ? 'page1' : <><Loader /><Pending /></>}</Suspense>;
    };
    const App = ({ id }: { id: number }) => <><Page />|<Derived model={model} id={id} /></>;
    const { container, rerender } = render(<App id={1} />);
    await wait();
    act(() => startTransition(() => setPage(2)));
    await wait();
    act(() => setPage(1));
    await wait();
    rerender(<App id={2} />);
    await wait();
    request.resolve('outdated');
    await wait();
    expect(container.textContent).toBe('page1|record2');
    expect(model()).toBe('record2');
  });

  // Activity 从 React 19.2 开始提供
  (Activity ? test : test.skip)('sent automatically by a component hidden by Activity', async () => {
    const model = glue('init');
    const request = defer();
    const Loader = () => <>{useModel<string>(model, () => request.promise, [])[0]}</>;
    const App = ({ id }: { id: number }) => <><Activity mode="hidden"><Loader /></Activity><Derived model={model} id={id} /></>;
    const { rerender } = render(<App id={1} />);
    await wait(50);
    rerender(<App id={2} />);
    await wait();
    request.resolve('outdated');
    await wait();
    expect(model()).toBe('record2');
  });

  // 被隐藏时已经写入 model，恢复后数据没有变化，也要取消。
  // React 19 恢复时不再执行写回的 effect，不会取消，这是原有的问题
  (reactMajor < 19 ? test : test.skip)('derived result is written while hidden by Suspense', async () => {
    const model = glue('init');
    const other = glue('a');
    const request = defer();
    const gate = defer();
    let hidden = false;
    const Item = () => <>{useDerivedStateWithModel<string>(model, () => `derived ${other()}`, [other])[0]}</>;
    const Gate = ({ active }: { active: boolean }) => {
      if (active && hidden) throw gate.promise;
      return null;
    };
    const App = ({ active }: { active: boolean }) => <Suspense fallback="fallback"><Item /><Gate active={active} /></Suspense>;
    const { container, rerender } = render(<App active={false} />);
    await wait();
    settle(model.race(request.promise));
    hidden = true;
    rerender(<App active />);
    await wait();
    act(() => { other('b'); });
    await wait();
    expect(model()).toBe('derived b');
    hidden = false;
    gate.resolve(undefined);
    await wait(50);
    request.resolve('outdated');
    await wait();
    expect(container.textContent).toBe('derived b');
    expect(model()).toBe('derived b');
    // 之后数据没有变化时，不再取消
    const next = defer();
    settle(model.race(next.promise));
    act(() => { model('other'); });
    await wait();
    next.resolve('data');
    await wait();
    expect(container.textContent).toBe('data');
  });

  // 写回的数据已经执行过 reducer
  [false, true].forEach((cloned) => {
    test(`reducer is not executed again${cloned ? ', cloned model' : ''}`, async () => {
      const model = glue<string, string>((state: string, data: string) => `${data}!`, 'init');
      const request = defer();
      let setName: (name: string) => void = () => undefined;
      const App = () => {
        const [name, set] = useState('a');
        setName = set;
        const [, clonedModel] = useModel<string>(model, () => request.promise, []);
        return <>{useDerivedStateWithModel<string>(cloned ? clonedModel : model, () => name, [name])[0]}</>;
      };
      const { container } = render(<App />);
      await wait();
      act(() => setName('b'));
      await wait();
      expect(container.textContent).toBe('b!');
      expect(model()).toBe('b!');
      request.resolve('data');
      await wait();
      expect(model()).toBe('b!');
    });
  });

  [false, true].forEach((cloned) => {
    (reactMajor > 17 ? test : test.skip)(`reducer is not executed again while hidden${cloned ? ', cloned model' : ''}`, async () => {
      const model = glue<string, string>((state: string, data: string) => `${data}!`, 'init');
      const other = glue('a');
      const Item = () => {
        const [, clonedModel] = useModel<string>(model);
        return <>{useDerivedStateWithModel<string>(cloned ? clonedModel : model, () => other(), [other])[0]}</>;
      };
      const Gate = ({ active }: { active: boolean }) => {
        if (active) throw new Promise(() => undefined);
        return null;
      };
      const App = ({ active }: { active: boolean }) => <Suspense fallback="fallback"><Item /><Gate active={active} /></Suspense>;
      const { rerender } = render(<App active={false} />);
      await wait();
      rerender(<App active />);
      await wait();
      act(() => { other('b'); });
      await wait();
      expect(model()).toBe('b!');
    });
  });

  // 结果没有变化时，不需要取消
  test('kept when the result does not change', async () => {
    const model = glue('init');
    const request = defer();
    let setId: (id: number) => void = () => undefined;
    const App = () => {
      const [id, set] = useState(1);
      setId = set;
      useModel<string>(model, () => request.promise, []);
      return <>{useDerivedStateWithModel<string>(model, (s) => s, [id])[0]}</>;
    };
    const { container } = render(<App />);
    await wait();
    act(() => setId(2));
    await wait();
    // 之后在其他地方更新 model，写回的数据也没有变化
    act(() => { model('other'); });
    await wait();
    expect(container.textContent).toBe('other');
    request.resolve('data');
    await wait();
    expect(container.textContent).toBe('data');
  });

  test('in onChange of the derived model', async () => {
    const query = glue('');
    const list = glue<string[]>(['init']);
    const request = defer();
    query.onChange((q) => {
      if (q) list.race(request.promise).catch(() => undefined);
      else list([]);
    });
    let setQ: (q: string) => void = () => undefined;
    const App = () => {
      const [q, set] = useState('');
      setQ = set;
      return <>{useDerivedStateWithModel<string>(query, () => q, [q])[0]}</>;
    };
    render(<App />);
    await wait();
    act(() => setQ('a'));
    await wait();
    act(() => setQ(''));
    await wait();
    request.resolve(['a']);
    await wait();
    expect(list()).toEqual([]);
  });
});
