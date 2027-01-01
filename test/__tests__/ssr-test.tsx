/**
 * @jest-environment node
 */
import * as React from 'react';
import * as ReactDOMServer from 'react-dom/server';
import { Writable } from 'stream';
import {
  createStore, FemoModel, glue, useBatchDerivedModel, useDerivedModel, useDerivedState, useDerivedStateWithModel, useModel, useSubscribe, SuspenseProvider,
} from '../../src';
import { pendingSet, serverReleaseConfig } from '../../src/core/serverRelease';
import { callbackToModelsMap, modelToCallbacksMap } from '../../src/core/unsubscribe';

const { renderToString } = ReactDOMServer;
// React 17 没有
const { renderToPipeableStream } = ReactDOMServer as any;

const wait = (time: number) => new Promise((resolve) => { setTimeout(resolve, time); });
const later = <T, >(value: T, time: number) => wait(time).then(() => value);

const RELEASE_TIME = 30;
const originTimeout = serverReleaseConfig.timeout;
// 等待没有挂载的订阅被解除
const waitForRelease = async () => {
  const deadline = Date.now() + 2000;
  while (pendingSet.size && Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    await wait(5);
  }
  expect(pendingSet.size).toBe(0);
};

beforeAll(() => { serverReleaseConfig.timeout = RELEASE_TIME; });
afterAll(() => { serverReleaseConfig.timeout = originTimeout; });
afterEach(async () => {
  await waitForRelease();
  expect(callbackToModelsMap.size).toBe(0);
  expect(modelToCallbacksMap.size).toBe(0);
});

describe('SSR', () => {
  test('interleaved requests render and serialize their own store', async () => {
    const initial = { user: { name: '' }, count: 0 };
    const request = async (count: number, name: Promise<string>) => {
      const store = createStore(initial);
      store.models.count(count);
      await store.models.user.race(name.then((value) => ({ name: value })));
      const App = () => {
        const [user] = useModel(store.models.user);
        const [id] = useModel(store.models.count);
        return <p>{user.name + id}</p>;
      };
      return { html: renderToString(<App />), data: JSON.parse(store.serialize()) };
    };
    let finishFirst!: (name: string) => void;
    const first = request(1, new Promise((resolve) => { finishFirst = resolve; }));
    const second = await request(2, Promise.resolve('B'));
    finishFirst('A');
    const result = await first;
    expect(result.html).toContain('>A1</p>');
    expect(result.data).toEqual({ user: { name: 'A' }, count: 1 });
    expect(second.html).toContain('>B2</p>');
    expect(second.data).toEqual({ user: { name: 'B' }, count: 2 });
  });

  test('render the current state', () => {
    const model = glue('hello');
    const App = () => <p>{useModel(model)[0]}</p>;
    expect(renderToString(<App />)).toContain('hello');
  });

  test.each<[string, (model: FemoModel<number>) => any]>([
    ['useModel', (model) => useModel(model)],
    ['useModel with control', (model) => useModel(model, undefined, [], {
      control: glue({ loading: true, successful: false, data: 0 }),
    })],
    ['useDerivedState', (model) => useDerivedState(() => model(), [model])],
    ['useDerivedStateWithModel', (model) => useDerivedStateWithModel(glue(0), () => model(), [model])],
    ['useDerivedModel', (model) => useDerivedModel(0, model(), (source) => source)],
    ['useBatchDerivedModel', (model) => useBatchDerivedModel(0, { source: model(), callback: (source: number) => source })],
    ['useSubscribe', (model) => useSubscribe([model], () => undefined)],
  ])('subscriptions are released: %s', async (_name, useHook) => {
    const model = glue(0);
    const App = () => {
      useHook(model);
      return null;
    };
    for (let i = 0; i < 3; i += 1) renderToString(<App />);
    // 渲染时会订阅，和浏览器中一致
    expect(callbackToModelsMap.size).toBeGreaterThan(0);
    await waitForRelease();
    expect(callbackToModelsMap.size).toBe(0);
  });

  test('only the subscriptions which are timed out are released', async () => {
    const first = glue(0);
    const second = glue(0);
    const App = ({ model }: { model: FemoModel<number> }) => <p>{useModel(model)[0]}</p>;
    serverReleaseConfig.timeout = 200;
    renderToString(<App model={first} />);
    await wait(120);
    renderToString(<App model={second} />);
    await wait(120);
    serverReleaseConfig.timeout = RELEASE_TIME;
    expect(modelToCallbacksMap.has(first)).toBe(false);
    expect(modelToCallbacksMap.has(second)).toBe(true);
  });

  test('subscriptions are released when the render throws', () => {
    const model = glue(0);
    const App = () => {
      useModel(model);
      useDerivedState(() => model(), [model]);
      useSubscribe([model], () => undefined);
      throw new Error('failed');
    };
    expect(() => renderToString(<App />)).toThrow('failed');
    // 由 afterEach 检查
  });

  test('a throwing service must not change the owner of the next chained race', async () => {
    const source = glue(0);
    const target = glue('initial');
    let finish!: (value: string) => void;
    let request!: Promise<unknown>;
    const stop = source.onChange((value) => {
      if (value === 1) {
        const pending = new Promise<string>((resolve) => { finish = resolve; });
        request = target.race(pending).catch(() => undefined);
      }
    });
    const Page = () => {
      useModel(0, () => { throw new Error('service failed'); }, []);
      return null;
    };
    try {
      await source.race(1);
      expect(() => renderToString(<Page />)).toThrow('service failed');
      await source.race(2);
      finish('stale');
      await request;
      expect(target()).toBe('initial');
    } finally {
      stop();
    }
  });

  test('status and callbacks', () => {
    const calls: any[] = [];
    const model = glue(1);
    const App = () => {
      const [state] = useModel(0, () => 3, [], {
        onChange: (s) => { calls.push(['change', s]); },
        onUpdate: (s) => { calls.push(['update', s]); },
      });
      const [, , { loading }] = useModel(0, () => later(1, 1));
      const [derived] = useDerivedState(() => model() * 10, [model]);
      useSubscribe([model], (s) => { calls.push(['subscribe', s]); });
      return <p>{`${state}:${loading}:${derived}`}</p>;
    };
    expect(renderToString(<App />)).toContain('3:true:10');
    expect(calls).toEqual([['change', 3], ['update', 3], ['subscribe', 1]]);
  });

  test('callbacks of an async service', async () => {
    const calls: number[] = [];
    const App = () => <p>{useModel(0, () => later(1, 5), [], { onChange: (s) => { calls.push(s); } })[0]}</p>;
    renderToString(<App />);
    await waitForRelease();
    expect(calls).toEqual([1]);
  });

  (renderToPipeableStream ? test : test.skip)('suspense in streaming', async () => {
    const calls: number[] = [];
    const Child = () => <p>{useModel(0, () => later(7, 5), [], {
      suspense: { key: 'ssr-streaming' },
      onChange: (s) => { calls.push(s); },
    })[0]}</p>;
    const html = await new Promise<string>((resolve, reject) => {
      let content = '';
      const writable = new Writable({
        write: (chunk, _encoding, next) => {
          content += chunk;
          next();
        },
        final: (next) => {
          resolve(content);
          next();
        },
      });
      const stream = renderToPipeableStream(<SuspenseProvider><React.Suspense fallback="loading"><Child /></React.Suspense></SuspenseProvider>, {
        onAllReady: () => stream.pipe(writable),
        onError: reject,
      });
    });
    expect(html).toContain('<p>7</p>');
    expect(calls).toEqual([7]);
  });

  test('the timer does not keep the process alive', () => {
    const spy = jest.spyOn(global, 'setTimeout');
    const App = () => <p>{useModel(0)[0]}</p>;
    renderToString(<App />);
    const timers = spy.mock.results.map(({ value }) => value);
    spy.mockRestore();
    expect(timers).toHaveLength(1);
    expect(timers[0].hasRef()).toBe(false);
  });
});
