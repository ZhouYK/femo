import React from 'react';
import { clearSuspenseError, useModel } from '../../src';
import { act, render } from '../utils/react';

const step = 50;
const realTimeout = setTimeout;
const advance = async (ms: number) => {
  for (let t = 0; t < ms; t += step) {
    jest.advanceTimersByTime(step);
    // 留出时间让 React 重试挂起的组件
    await new Promise((resolve) => { realTimeout(resolve, 1); }); // eslint-disable-line no-await-in-loop
  }
};

// 一显示就返回，这时失败的结果还在
const waitForText = async (container: HTMLElement, text: string) => {
  for (let t = 0; t < 1000 && container.textContent !== text; t += step) await advance(step); // eslint-disable-line no-await-in-loop
  expect(container.textContent).toBe(text);
};

class Boundary extends React.Component<{ onRetry?: () => void; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  retry = () => {
    this.props.onRetry?.();
    this.setState({ failed: false });
  };

  render() {
    return this.state.failed ? <button onClick={this.retry}>重试</button> : this.props.children;
  }
}

describe('clearSuspenseError', () => {
  beforeAll(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterAll(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const click = (container: HTMLElement) => act(() => {
    (container.querySelector('button') as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

  const Show = ({ data }: { data: string | null }) => {
    if (!data) throw new Error('没有数据');
    return <>{data}</>;
  };

  // 第一次请求失败，之后成功
  const setup = (key: string, child: boolean, onRetry?: () => void) => {
    const requests = { count: 0 };
    const Card = () => {
      const [data] = useModel<string | null>(null, () => {
        requests.count += 1;
        const failed = requests.count === 1;
        return new Promise((resolve, reject) => {
          setTimeout(() => (failed ? reject(new Error('失败')) : resolve('成功')), 300);
        });
      }, [], { suspense: { key } });
      if (child) return <Show data={data} />;
      if (!data) throw new Error('没有数据');
      return <>{data}</>;
    };
    const view = render(<Boundary onRetry={onRetry}><React.Suspense fallback="加载中"><Card /></React.Suspense></Boundary>);
    return { requests, container: view.container };
  };

  test.each([['组件自身抛错', false], ['子组件抛错', true]])('%s：失败的结果还没有清除时，重试会马上重新请求', async (name, child) => {
    const key = `clear-${name}`;
    const { requests, container } = setup(key, child, () => clearSuspenseError(key));
    await waitForText(container, '重试');
    click(container);
    await advance(step);
    expect(requests.count).toBe(2);
    expect(container.textContent).toBe('加载中');
    // 上一次失败的定时器不会清除新的请求
    await waitForText(container, '成功');
    expect(requests.count).toBe(2);
  });

  test('不调用，或者 key 不同时，仍然由定时器清除', async () => {
    const { requests, container } = setup('clear-timer', false, () => clearSuspenseError('clear-other'));
    await waitForText(container, '重试');
    click(container);
    expect(requests.count).toBe(1);
    await advance(200);
    expect(container.textContent).toBe('重试');
    click(container);
    await waitForText(container, '成功');
    expect(requests.count).toBe(2);
  });

  test('不影响正在进行的请求和成功的结果', async () => {
    const requests = [0, 0];
    const Card = ({ index, time }: { index: number; time: number }) => {
      const [data] = useModel<string | null>(null, () => {
        requests[index] += 1;
        return new Promise((resolve) => { setTimeout(() => resolve(`数据${index}`), time); });
      }, [], { suspense: { key: `clear-keep-${index}` } });
      return <>{data}</>;
    };
    const { container } = render(<React.Suspense fallback="加载中"><Card index={0} time={200} /><Card index={1} time={600} /></React.Suspense>);
    const clear = () => [0, 1].forEach((index) => clearSuspenseError(`clear-keep-${index}`));
    await advance(100);
    clear();
    await advance(200);
    // 第一个已经成功，还在等待第二个
    clear();
    await waitForText(container, '数据0数据1');
    expect(requests).toEqual([1, 1]);
  });
});
