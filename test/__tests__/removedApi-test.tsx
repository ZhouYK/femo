import * as React from 'react';
import * as femo from '../../src';
import { act, isDevelopment, reactMajor, render } from '../utils/react';

const { glue, subscribe, useModel } = femo;
const wait = (time = 20) => new Promise<void>((resolve) => { setTimeout(resolve, time); });

// 4.0 移除的 API，以及迁移说明中的替代写法
test('removed exports', () => {
  ['gluer', 'useIndividualModel', 'useLight', 'useSkipOnce', 'useSubscribe', 'runtimeVar'].forEach((name) => {
    expect(femo).not.toHaveProperty(name);
  });
});

test('each suspenseKey is reported once in development', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const App = ({ name }: { name: string }) => <>{useModel('', () => Promise.resolve(name), [], { suspenseKey: name } as any)[0]}</>;
    const { container } = render(<><App name="user" /><App name="user" /><App name="list" /></>);
    await wait();
    expect(container.textContent).toBe('useruserlist');
    const keys = error.mock.calls.map(([message]) => /suspenseKey（(.*)）/.exec(String(message))?.[1]).filter(Boolean);
    expect(keys).toEqual(isDevelopment ? ['user', 'list'] : []);
    // key 是动态生成的时候，不会一直提示
    render(<>{Array.from({ length: 20 }, (_, index) => <App key={index} name={`item${index}`} />)}</>);
    await wait();
    expect(error.mock.calls.filter(([message]) => String(message).includes('suspenseKey'))).toHaveLength(isDevelopment ? 10 : 0);
  } finally {
    error.mockRestore();
  }
});

test('suspense.persist has no effect and is reported once for each key in development', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const reported = () => error.mock.calls.map(([message]) => /suspense\.persist（key：(.*?)）/.exec(String(message))?.[1]).filter(Boolean);
  try {
    let setId: (id: string) => void = () => undefined;
    const App = () => {
      const [id, changeId] = React.useState('a');
      setId = changeId;
      const suspense: any = { key: 'removedApi-persist', persist: true };
      const [data, , { loading }] = useModel<string>('', () => wait(30).then(() => id), [id], { suspense });
      return <>{`${id}:${data}:${loading}`}</>;
    };
    const { container } = render(<React.Suspense fallback="fallback"><App /></React.Suspense>);
    const waitForText = async (text: string) => {
      for (let i = 0; i < 100 && container.textContent !== text; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await wait();
      }
      expect(container.textContent).toBe(text);
    };
    await waitForText('a:a:false');
    // 依赖变化时不会挂起，通过 loading 判断
    act(() => setId('b'));
    expect(container.textContent).toBe('b:a:true');
    await waitForText('b:b:false');
    expect(reported()).toEqual(isDevelopment ? ['removedApi-persist'] : []);

    const Item = ({ name }: { name: string }) => <>{useModel(name, undefined, [], { suspense: { key: name, persist: true } } as any)[0]}</>;
    render(<>{Array.from({ length: 20 }, (_, index) => <Item key={index} name={`item${index}`} />)}</>);
    expect(reported()).toHaveLength(isDevelopment ? 10 : 0);
  } finally {
    error.mockRestore();
  }
});

// 直接使用 ES 产物，并且没有替换 process.env.NODE_ENV
test('useModel works without process when suspenseKey is not used', () => {
  const values: number[] = [];
  const App = () => {
    const { env } = process;
    Object.defineProperty(process, 'env', { configurable: true, get: () => { throw new ReferenceError('process is not defined'); } });
    try {
      values.push(useModel(1)[0]);
    } finally {
      Object.defineProperty(process, 'env', {
        configurable: true, enumerable: true, writable: true, value: env,
      });
    }
    return null;
  };
  render(<App />);
  expect(values[0]).toBe(1);
});

// 代替 useIndividualModel(model)：复制当前的数据，不共用外部的 model
test('copy data of an external model', () => {
  const external = glue('external');
  let update: (data: string) => void = () => undefined;
  const App = () => {
    const [data, model] = useModel<string>(() => external());
    update = model;
    return <>{data}</>;
  };
  const { container } = render(<App />);
  act(() => { update('internal'); });
  expect(container.textContent).toBe('internal');
  expect(external()).toBe('external');
  act(() => { external('changed'); });
  expect(container.textContent).toBe('internal');
});

// 代替 useSubscribe：组件挂起时不会重复订阅，卸载后不再执行
(reactMajor > 17 ? test : test.skip)('subscribe in useEffect of a suspended component', async () => {
  const model = glue(0);
  const callback = jest.fn();
  let subscribed = false;
  const App = () => {
    React.useEffect(() => {
      subscribed = true;
      return subscribe([model], (value) => callback(value), false);
    }, []);
    return <>{useModel('', () => wait(5).then(() => 'data'), [], { suspense: { key: 'removedApi' } })[0]}</>;
  };
  const { container, unmount } = render(<React.Suspense fallback="fallback"><App /></React.Suspense>);
  // 内容显示后，effect 可能还没有执行
  for (let i = 0; i < 100 && !subscribed; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await wait();
  }
  expect(container.textContent).toBe('data');
  model(1);
  await wait();
  expect(callback.mock.calls).toEqual([[1]]);
  unmount();
  model(2);
  expect(callback).toBeCalledTimes(1);
});
