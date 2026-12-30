import React from 'react';
import { useModel } from '../../src';
import { act, render } from '../utils/react';

// 服务和缓存使用假时钟。每步留出时间让 React 重试挂起的组件。
const step = 50;
const realTimeout = setTimeout;
const advance = async (ms = step) => {
  jest.advanceTimersByTime(ms);
  await new Promise((resolve) => { realTimeout(resolve, 1); });
};

class Boundary extends React.Component<{ name: string; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    if (!this.state.failed) return this.props.children;
    return <button id={this.props.name} onClick={() => this.setState({ failed: false })}>重试</button>;
  }
}

describe('错误边界中的请求失败和重试（#120）', () => {
  // 整组用例共用一个时钟，避免 React 19 推迟显示 fallback 时看到时间倒退。
  beforeAll(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterAll(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const checkRetries = async (a: number, b: number, retryAfter: number, background = false) => {
    const requests = [0, 0];
    const clicks = [0, 0];
    const nextClick = [0, 0];
    const Card = ({ index, time }: { index: number; time: number }) => {
      const [data] = useModel<string | null>(null, () => {
        requests[index] += 1;
        return new Promise((resolve, reject) => {
          // 最后一次点击后恢复，确认两边都能显示新数据。
          if (clicks[index] === 6) resolve('成功');
          else setTimeout(() => reject(new Error('失败')), time);
        });
      }, [], { suspense: { key: `retry-${a}-${b}-${retryAfter}-${index}` } });
      if (!data) throw new Error('没有数据');
      return <>{data}</>;
    };
    const Other = ({ id }: { id: number }) => {
      useModel(null, () => Promise.resolve(null), [], { suspense: { key: `retry-other-${id}` } });
      return null;
    };
    const Background = () => {
      const [id, setId] = React.useState(0);
      React.useEffect(() => {
        const timer = setInterval(() => setId((i) => i + 1), 700);
        return () => clearInterval(timer);
      }, []);
      return <React.Suspense fallback={null}><Other key={id} id={id} /></React.Suspense>;
    };
    const { container, unmount } = render(
      <>
        {[a, b].map((time, index) => (
          <Boundary key={index} name={`retry-${index}`}>
            <React.Suspense fallback="加载中"><Card index={index} time={time} /></React.Suspense>
          </Boundary>
        ))}
        {background && <Background />}
      </>,
    );
    try {
      for (let t = step; t <= 45000; t += step) {
        // eslint-disable-next-line no-await-in-loop
        await advance();
        if (container.textContent === '成功成功') break;
        [0, 1].forEach((index) => {
          const button = document.getElementById(`retry-${index}`);
          if (!button) return;
          if (!nextClick[index]) nextClick[index] = t + retryAfter;
          if (t < nextClick[index]) return;
          const before = requests[index];
          clicks[index] += 1;
          act(() => { button.click(); });
          expect(requests[index]).toBe(before + 1);
          nextClick[index] = 0;
        });
      }
      expect(container.textContent).toBe('成功成功');
      expect(clicks).toEqual([6, 6]);
    } finally {
      unmount();
    }
  };

  test.each([
    [2000, 3000, 1500],
    [300, 1500, 350],
    [1000, 1500, 600],
    [2000, 3000, 1000],
    [300, 1500, 1000],
    [1000, 3000, 1000],
  ])('请求 %i / %i 毫秒后失败，%i 毫秒后点击重试都会重新请求', (a, b, retryAfter) => checkRetries(a, b, retryAfter));

  test('页面别处每 700 毫秒加载成功一次，不影响重试', () => checkRetries(2000, 3000, 1500, true));

  test.each([0, 130])('抛错前耗时 %i 毫秒，显示错误后重试时清理定时器还没有执行', async (renderTime) => {
    const now = jest.spyOn(Date, 'now');
    let requests = 0;
    const Card = () => {
      const [data] = useModel<string | null>(null, () => {
        requests += 1;
        if (requests > 1) return Promise.resolve('成功');
        return new Promise((_, reject) => { setTimeout(() => reject(new Error('失败')), 300); });
      }, [], { suspense: { key: `retry-before-timer-${renderTime}` } });
      if (!data) {
        // React 在一次失败后可能再次调用组件，仍要读到同一份失败结果。
        if (renderTime) now.mockReturnValue(Date.now() + renderTime);
        throw new Error('没有数据');
      }
      return <>{data}</>;
    };
    const { container, unmount } = render(
      <Boundary name="before-timer"><React.Suspense fallback="加载中"><Card /></React.Suspense></Boundary>,
    );
    try {
      // 先让请求失败，再处理 React 的调度任务。总共只推进 50 毫秒，
      // 即使调度延迟，100 毫秒的缓存清理定时器也不会先执行。
      await advance(300);
      for (let i = 0; i < 50 && !container.querySelector('button'); i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await advance(1);
      }
      expect(container.querySelector('button')).not.toBeNull();
      expect(requests).toBe(1);
      // 模拟主线程忙，点击排在定时器之前。
      now.mockReturnValue(Date.now() + 350);
      act(() => { container.querySelector('button')?.click(); });
      expect(requests).toBe(2);
    } finally {
      now.mockRestore();
      unmount();
    }
  });

  test.each([
    [800, 2300, 0],
    [1000, 1500, 0],
    [800, 2300, 1000],
  ])('同一 Suspense 中的两个错误边界都抛错时，不会一直请求（%i / %i 毫秒，父组件刷新间隔 %i）', async (a, b, interval) => {
    const requests = [0, 0];
    const Card = ({ index, time }: { index: number; time: number }) => {
      const [data] = useModel<string | null>(null, () => {
        requests[index] += 1;
        return new Promise<never>((_, reject) => { setTimeout(() => reject(new Error('失败')), time); });
      }, [], { suspense: { key: `retry-nested-${a}-${b}-${interval}-${index}` } });
      if (!data) throw new Error('没有数据');
      return <>{data}</>;
    };
    const page = () => (
      <React.Suspense fallback="加载中">
        <Boundary name="nested-0"><Card index={0} time={a} /></Boundary>
        <Boundary name="nested-1"><Card index={1} time={b} /></Boundary>
      </React.Suspense>
    );
    const { container, rerender, unmount } = render(page());
    try {
      for (let t = step; t <= 30000 && container.textContent !== '重试重试'; t += step) {
        // eslint-disable-next-line no-await-in-loop
        await advance();
        if (interval && t % interval === 0) rerender(page());
      }
      expect(container.textContent).toBe('重试重试');
      const settled = [...requests];
      await advance(3000);
      rerender(page());
      expect(container.textContent).toBe('重试重试');
      expect(requests).toEqual(settled);
    } finally {
      unmount();
    }
  });

  test('同一 Suspense 中的组件都能显示失败结果，父组件定时刷新也不会一直请求', async () => {
    const requests = [0, 0];
    const Item = ({ index, time }: { index: number; time: number }) => {
      const [data] = useModel<any>('空', () => {
        requests[index] += 1;
        return new Promise((_, reject) => { setTimeout(() => reject(new Error('失败')), time); });
      }, [], { suspense: { key: `retry-siblings-${index}` } });
      return <>{data}</>;
    };
    const page = () => <React.Suspense fallback="加载中"><Item index={0} time={800} /><Item index={1} time={2300} /></React.Suspense>;
    const { container, rerender, unmount } = render(page());
    try {
      for (let t = step; t <= 30000 && container.textContent !== '空空'; t += step) {
        // eslint-disable-next-line no-await-in-loop
        await advance();
        if (t % 1000 === 0) rerender(page());
      }
      expect(container.textContent).toBe('空空');
      const settled = [...requests];
      rerender(page());
      expect(requests).toEqual(settled);
    } finally {
      unmount();
    }
  });
});
