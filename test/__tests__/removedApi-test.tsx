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

test('suspenseKey is reported once in development', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const App = () => <>{useModel('', () => Promise.resolve('data'), [], { suspenseKey: 'removed' } as any)[0]}</>;
    const { container } = render(<><App /><App /></>);
    await wait();
    expect(container.textContent).toBe('datadata');
    const messages = error.mock.calls.map(([message]) => String(message)).filter((message) => message.includes('suspenseKey'));
    expect(messages).toHaveLength(isDevelopment ? 1 : 0);
  } finally {
    error.mockRestore();
  }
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
  const App = () => {
    React.useEffect(() => subscribe([model], (value) => callback(value), false), []);
    return <>{useModel('', () => wait(5).then(() => 'data'), [], { suspense: { key: 'removedApi' } })[0]}</>;
  };
  const { container, unmount } = render(<React.Suspense fallback="fallback"><App /></React.Suspense>);
  for (let i = 0; i < 100 && container.textContent !== 'data'; i += 1) {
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
