import * as React from 'react';
import { glue, useDerivedState, useDerivedStateWithModel, useModel } from '../../src';
import { modelToCallbacksMap } from '../../src/core/unsubscribe';
import { act, isDevelopment, isProduction, reactMajor, render, testKnownIssue } from '../utils/react';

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

describe('StrictMode', () => {
  // 18+ 的开发包会在 StrictMode 下重复执行 effect
  const effectsRunTwice = reactMajor >= 18 && !isProduction;

  testKnownIssue({ when: effectsRunTwice && !isDevelopment, issue: 'femo#71', expected: '1', received: '0' }, 'useModel sync update', () => {
    const model = glue(0);
    const App = () => <>{useModel(model)[0]}</>;
    const { container } = render(<StrictMode><App /></StrictMode>);
    act(() => { model(1); });
    expect(container.textContent).toBe('1');
  });

  testKnownIssue({ when: effectsRunTwice, issue: 'femo#70', expected: 'data:false', received: 'init:true' }, 'useModel async service', async () => {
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

  testKnownIssue({ when: !isDevelopment, issue: 'femo#71', expected: '1', received: '0' }, 'useModel updates after being visible again', async () => {
    const model = glue(0);
    const container = await renderInActivity(() => <>{useModel(model)[0]}</>);
    act(() => { model(1); });
    expect(container.textContent).toBe('1');
  });

  testKnownIssue({ when: true, issue: 'femo#71', expected: '1', received: '0' }, 'useModel shows the update made while hidden', async () => {
    const model = glue(0);
    const container = await renderInActivity(() => <>{useModel(model)[0]}</>, () => { model(1); });
    await expectText(container, '1');
  });

  testKnownIssue({ when: true, issue: 'femo#70', expected: 'data:false', received: 'init:true' }, 'useModel async update after being visible again', async () => {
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
  testKnownIssue({ when: true, issue: 'femo#75', expected: false, received: true }, 'no subscription left after suspense', async () => {
    const model = glue(0);
    const App = () => <>{useModel(model, () => later(1, 5), [], { suspense: { key: 'compat' } })[0]}</>;
    const { container, unmount } = render(<Suspense fallback="loading"><App /></Suspense>);
    expect(container.textContent).toBe('loading');
    await expectText(container, '1');
    unmount();
    expect(modelToCallbacksMap.has(model)).toBe(false);
  });
});

describe('useDerivedState', () => {
  testKnownIssue({ when: reactMajor < 18, issue: 'femo#73', expected: '20', received: '0' }, 'should show the latest value of dependent model', async () => {
    const dep = glue(1);
    const App = () => <>{useDerivedState(0, () => dep() * 10, [dep])[0]}</>;
    const { container } = render(<App />);
    // 不在 act 中更新，模拟在异步回调里更新的场景
    dep(2);
    await expectText(container, '20');
  });
});
