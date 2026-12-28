import * as React from 'react';
import * as ReactDOM from 'react-dom';
import { Inject, SuspenseProvider, useModel } from '../../src';

const { Suspense } = React;
const isLegacy = Number(React.version.split('.')[0]) < 18;

const later = <T, >(value: T, time: number) => new Promise<T>((resolve) => { setTimeout(() => resolve(value), time); });
// React 19 会延迟显示挂起后的内容
const waitForReveal = () => later(null, 500);

// 不使用 act：需要真实地等待挂起后的重试
const mount = () => {
  const container = document.createElement('div');
  // eslint-disable-next-line global-require
  const root = isLegacy ? null : require('react-dom/client').createRoot(container);
  return {
    container,
    render: (element: React.ReactElement | null) => {
      if (root) root.render(element);
      else (ReactDOM as any).render(element || <></>, container);
    },
  };
};

describe('suspense in browser', () => {
  let actEnvironment: any;
  let errorSpy: jest.SpyInstance;
  beforeAll(() => {
    actEnvironment = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterAll(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    errorSpy.mockRestore();
  });

  test('SuspenseProvider inside Suspense does not request repeatedly', async () => {
    const service = jest.fn(() => later('a', 10));
    const Child = () => <>{useModel('', service, [], { suspense: { key: 'browser-provider' } })[0]}</>;
    const { container, render } = mount();
    // 首次渲染被挂起时，SuspenseProvider 的状态会被丢弃
    render(<Suspense fallback="loading"><SuspenseProvider><Child /></SuspenseProvider></Suspense>);
    await waitForReveal();
    expect(container.textContent).toBe('a');
    expect(service).toBeCalledTimes(1);
    render(null);
  });

  test('Inject outside Suspense requests once', async () => {
    const service = jest.fn(() => later('a', 10));
    const Content = ({ suspenseKey }: { suspenseKey: string }) => (
      <>{useModel('', service, [], { suspense: { key: suspenseKey } })[0]}</>
    );
    const List = Inject<any>(({ suspenseKeys }) => (
      <Suspense fallback="loading"><Content suspenseKey={suspenseKeys[0]} /></Suspense>
    ))(1);
    const { container, render } = mount();
    render(<List />);
    await waitForReveal();
    expect(container.textContent).toBe('a');
    expect(service).toBeCalledTimes(1);
    render(null);
  });

  // README 中推荐的写法：参数同时放到 key 和依赖中
  test.each([false, true])('params in both key and deps, persist: %s', async (persist) => {
    const service = jest.fn((id: number) => later(`${id};`, 10));
    const User = ({ id }: { id: number }) => (
      <>{useModel('', () => service(id), [id], { suspense: { key: `browser-user-${persist}-${id}`, persist } })[0]}</>
    );
    const page = (key: string, ...ids: number[]) => (
      <React.Fragment key={key}>
        {ids.map((id, index) => (
          // eslint-disable-next-line react/no-array-index-key
          <Suspense key={index} fallback="loading"><User id={id} /></Suspense>
        ))}
      </React.Fragment>
    );
    const { container, render } = mount();
    // 切换参数
    render(page('a', 1));
    await waitForReveal();
    expect(container.textContent).toBe('1;');
    render(page('a', 2));
    await waitForReveal();
    expect(container.textContent).toContain('2;');
    // 加载过程中离开
    render(page('b', 3));
    // 等请求发出后再离开。固定等待几毫秒不可靠：机器慢时 React 可能还没有开始渲染
    for (let i = 0; i < 500 && service.mock.calls.length < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await later(null, 1);
    }
    render(page('c', 4, 5));
    await waitForReveal();
    expect(container.textContent).toBe('4;5;');
    expect(service.mock.calls.map(([id]) => id)).toEqual([1, 2, 3, 4, 5]);
    render(null);
  });
});
