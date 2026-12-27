import * as React from 'react';
import { glue, useDerivedState, useDerivedStateWithModel, useModel } from '../../src';
import { reclaimConfig, uncommittedSet } from '../../src/core/reclaim';
import { modelToCallbacksMap } from '../../src/core/unsubscribe';
import { act, render } from '../utils/react';

const { StrictMode, Suspense } = React;
const Activity = (React as any).Activity as React.FC<{ mode: 'visible' | 'hidden' }> | undefined;

const later = <T, >(value: T, time: number) => new Promise<T>((resolve) => {
  setTimeout(() => resolve(value), time);
});
const wait = (time = 50) => later(undefined, time);

// 轮询直到内容符合预期，避免机器负载高时固定的等待时间不够
const expectText = async (container: HTMLElement, text: string) => {
  const deadline = Date.now() + 1000;
  while (container.textContent !== text && Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    await wait(10);
  }
  expect(container.textContent).toBe(text);
};

// 缩短回收没有提交的订阅的时间
const originTimeout = reclaimConfig.timeout;
beforeAll(() => { reclaimConfig.timeout = 30; });
afterAll(() => { reclaimConfig.timeout = originTimeout; });

describe('StrictMode', () => {
  test('useModel sync update', () => {
    const model = glue(0);
    const App = () => <>{useModel(model)[0]}</>;
    const { container } = render(<StrictMode><App /></StrictMode>);
    act(() => { model(1); });
    expect(container.textContent).toBe('1');
  });

  test('useModel async service', async () => {
    const App = () => {
      const [state, , { loading }] = useModel('init', () => later('data', 5), []);
      return <>{`${state}:${loading}`}</>;
    };
    const { container } = render(<StrictMode><App /></StrictMode>);
    expect(container.textContent).toBe('init:true');
    await expectText(container, 'data:false');
  });

  test('useDerivedStateWithModel update', () => {
    const model = glue(0);
    const App = () => <>{useDerivedStateWithModel(model, (s) => s, [1])[0]}</>;
    const { container } = render(<StrictMode><App /></StrictMode>);
    act(() => { model(1); });
    expect(container.textContent).toBe('1');
  });
});

// Activity 从 React 19.2 开始提供
(Activity ? describe : describe.skip)('Activity', () => {
  const Wrapper = Activity as React.FC<{ mode: 'visible' | 'hidden' }>;

  const renderInActivity = async (App: React.FC, whenHidden?: () => void) => {
    // 复用同一个 element，避免切换显示状态时 App 因为父组件而重新渲染
    const app = <App />;
    const { container, rerender } = render(<Wrapper mode="visible">{app}</Wrapper>);
    await wait();
    rerender(<Wrapper mode="hidden">{app}</Wrapper>);
    await wait();
    whenHidden?.();
    await wait();
    rerender(<Wrapper mode="visible">{app}</Wrapper>);
    await wait();
    return container;
  };

  test('useModel updates after being visible again', async () => {
    const model = glue(0);
    const container = await renderInActivity(() => <>{useModel(model)[0]}</>);
    act(() => { model(1); });
    expect(container.textContent).toBe('1');
  });

  test('useModel shows the update made while hidden', async () => {
    const model = glue(0);
    const container = await renderInActivity(() => <>{useModel(model)[0]}</>, () => { model(1); });
    await expectText(container, '1');
  });

  test('useModel async update after being visible again', async () => {
    let update: (data: Promise<string>) => void = () => undefined;
    const container = await renderInActivity(() => {
      const [state, model, { loading }] = useModel('init');
      update = model;
      return <>{`${state}:${loading}`}</>;
    });
    act(() => { update(later('data', 5)); });
    expect(container.textContent).toBe('init:true');
    await expectText(container, 'data:false');
  });

  test('useDerivedStateWithModel', async () => {
    const model = glue(0);
    const container = await renderInActivity(
      () => <>{useDerivedStateWithModel(model, (s) => s, [1])[0]}</>,
      () => { model(1); },
    );
    expect(container.textContent).toBe('1');
    act(() => { model(2); });
    expect(container.textContent).toBe('2');
  });
});

describe('discarded render', () => {
  test('no subscription left after suspense', async () => {
    const model = glue(0);
    const App = () => <>{useModel(model, () => later(1, 5), [], { suspense: { key: 'compat' } })[0]}</>;
    const { container, unmount } = render(<Suspense fallback="loading"><App /></Suspense>);
    expect(container.textContent).toBe('loading');
    await expectText(container, '1');
    unmount();
    // 挂起时的渲染会被丢弃，超时后回收
    for (let i = 0; i < 100 && uncommittedSet.size; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await wait();
    }
    expect(modelToCallbacksMap.has(model)).toBe(false);
  });
});

// 不在 act 中更新，模拟在异步回调里更新的场景：React 17 会在更新时同步渲染
describe('dependent model updates outside act', () => {
  test('useDerivedState', async () => {
    const dep = glue(1);
    const onCommit = jest.fn();
    const App = () => {
      const [state, model] = useDerivedState(0, () => dep() * 10, [dep]);
      React.useLayoutEffect(() => { onCommit(state, model()); });
      return <>{state}</>;
    };
    const { container } = render(<App />);
    onCommit.mockClear();
    dep(2);
    await expectText(container, '20');
    dep(3);
    await expectText(container, '30');
    await wait();
    // 每次更新只提交一次，且没有提交过旧的值
    expect(onCommit.mock.calls).toEqual([[20, 20], [30, 30]]);
  });

  test('useDerivedStateWithModel', async () => {
    const dep = glue(1);
    const model = glue(0);
    const onChange = jest.fn();
    model.onChange(onChange);
    const App = () => <>{useDerivedStateWithModel(model, () => dep() * 10, [dep])[0]}</>;
    const Peer = () => <>{useModel(model)[0]}</>;
    const { container } = render(<><App />|<Peer /></>);
    onChange.mockClear();
    dep(2);
    await expectText(container, '20|20');
    dep(3);
    await expectText(container, '30|30');
    expect(onChange.mock.calls.map(([state]) => state)).toEqual([20, 30]);
  });
});
