import React from 'react';
import { FemoModel, LoadingStatus, ServiceControl } from '../../index';
import { clearSuspenseError, glue, useModel } from '../../src';
import { act, reactMajor, render } from '../utils/react';

const wait = (time: number) => new Promise((resolve) => { setTimeout(resolve, time); });
// React 19 显示 Suspense 的内容时，可能会推迟约 300 毫秒
const waitFor = async (check: () => boolean) => {
  for (let t = 0; t < 1500 && !check(); t += 10) await wait(10); // eslint-disable-line no-await-in-loop
  expect(check()).toBe(true);
};
const request = (data: string, failed = false) => new Promise<string>((resolve, reject) => {
  setTimeout(() => (failed ? reject(new Error(data)) : resolve(data)), 50);
});

type Result = { data: any; model: FemoModel<any>; status: LoadingStatus };
const pick = ({ data, status: { loading, successful, error } }: Result) => ({ data, loading, successful, error: error?.message ?? error ?? null });

describe('suspense.key 首次加载后的状态', () => {
  let count = 0;

  const setup = (service: (id: string) => any, options: { persist?: boolean; model?: FemoModel<any>; } = {}) => {
    count += 1;
    const key = `suspense-status-${count}`;
    const ref: { current?: Result } = {};
    const counts = { requests: 0, commits: 0 };
    let setId: (id: string) => void = () => undefined;
    const Card = ({ id }: { id: string }) => {
      const [data, model, status] = useModel<any>((options.model ?? null) as any, () => {
        counts.requests += 1;
        return service(id);
      }, [id], { suspense: { key, persist: options.persist } });
      React.useLayoutEffect(() => {
        counts.commits += 1;
        ref.current = { data, model, status };
      });
      return null;
    };
    const App = () => {
      const [id, changeId] = React.useState('a');
      setId = changeId;
      return <React.Suspense fallback="加载中"><Card id={id} /></React.Suspense>;
    };
    const { unmount } = render(<App />);
    return { ref, counts, unmount, setId: (id: string) => act(() => setId(id)) };
  };

  test.each([false, true])('成功时 successful 为 true，persist：%s', async (persist) => {
    const { ref, counts, unmount } = setup((id) => request(id), { persist });
    await waitFor(() => !!ref.current);
    expect(pick(ref.current!)).toEqual({ data: 'a', loading: false, successful: true, error: null });
    await wait(50);
    expect(counts).toEqual({ requests: 1, commits: 1 });
    unmount();
  });

  test.each([false, true])('失败时可以拿到 error，persist：%s', async (persist) => {
    const { ref, counts, unmount } = setup(() => request('失败', true), { persist });
    await waitFor(() => !!ref.current);
    expect(pick(ref.current!)).toEqual({ data: null, loading: false, successful: false, error: '失败' });
    await wait(50);
    expect(counts.requests).toBe(1);
    unmount();
  });

  test.each([false, true])('之后依赖变化，状态会更新，persist：%s', async (persist) => {
    const { ref, setId, unmount } = setup((id) => request(id, id !== 'b'), { persist });
    await waitFor(() => !!ref.current);
    expect(pick(ref.current!)).toMatchObject({ successful: false, error: 'a' });
    setId('b');
    await waitFor(() => ref.current!.data === 'b');
    expect(pick(ref.current!)).toEqual({ data: 'b', loading: false, successful: true, error: null });
    setId('c');
    await waitFor(() => !!ref.current!.status.error);
    expect(pick(ref.current!)).toEqual({ data: 'b', loading: false, successful: false, error: 'c' });
    unmount();
  });

  test('之后同步更新，successful 重置为 false', async () => {
    const { ref, unmount } = setup((id) => request(id));
    await waitFor(() => !!ref.current);
    act(() => { ref.current!.model.race('同步'); });
    await waitFor(() => ref.current!.data === '同步');
    expect(pick(ref.current!)).toEqual({ data: '同步', loading: false, successful: false, error: null });
    unmount();
  });

  test('请求被其他更新取代时，不返回竞争错误', async () => {
    const model = glue<any>(null);
    const { ref, unmount } = setup((id) => request(id), { model });
    await wait(10);
    model.race(request('其他')).catch(() => undefined);
    await waitFor(() => ref.current?.data === '其他');
    expect(pick(ref.current!)).toEqual({ data: '其他', loading: false, successful: false, error: null });
    unmount();
  });

  test('persist 中依赖变化的请求失败时，使用同一个 key 的新组件也能拿到 error', async () => {
    const key = 'suspense-status-shared';
    const ref: { current?: Result } = {};
    const Card = ({ id, onCommit }: { id: string; onCommit?: (result: Result) => void }) => {
      const [data, model, status] = useModel<any>(null, () => request(id, id === 'b'), [id], { suspense: { key, persist: true } });
      React.useLayoutEffect(() => { onCommit?.({ data, model, status }); });
      return <>{String(data)}</>;
    };
    let next: () => void = () => undefined;
    const App = () => {
      const [step, setStep] = React.useState(0);
      next = () => setStep((n) => n + 1);
      return (
        <React.Suspense fallback="加载中">
          {step > 1 && <Card id="b" onCommit={(result) => { ref.current = result; }} />}
          <Card id={step ? 'b' : 'a'} />
        </React.Suspense>
      );
    };
    const { container, unmount } = render(<App />);
    await waitFor(() => container.textContent === 'a');
    act(() => next());
    await wait(10);
    // 新组件在前面，会先读到失败的结果
    act(() => next());
    await waitFor(() => !!ref.current);
    expect(pick(ref.current!)).toEqual({ data: null, loading: false, successful: false, error: 'b' });
    unmount();
  });

  // persist 中，已经挂载的组件渲染时也会读取缓存，缓存可能来自使用同一个 key 的其他组件
  const setupShared = (serviceA: (() => any) | undefined, serviceB: () => any) => {
    count += 1;
    const suspense = { key: `suspense-status-${count}`, persist: true };
    const ref: { current?: Result } = {};
    let loaded = false;
    let rendered = 0;
    let change: (step: number) => void = () => undefined;
    const A = ({ step }: { step: number }) => {
      const [data, model, status] = useModel<any>(null, serviceA, [], { suspense });
      React.useLayoutEffect(() => {
        ref.current = { data, model, status };
        rendered = step;
      });
      return null;
    };
    const B = () => {
      useModel<any>(null, serviceB, [], { suspense });
      React.useLayoutEffect(() => { loaded = true; });
      return null;
    };
    const App = () => {
      const [step, setStep] = React.useState(0);
      change = setStep;
      return (
        <>
          <React.Suspense fallback="加载中"><A step={step} /></React.Suspense>
          {step > 0 && <React.Suspense fallback="加载中"><B /></React.Suspense>}
        </>
      );
    };
    const { unmount } = render(<App />);
    return {
      key: suspense.key,
      ref,
      unmount,
      // B 挂载后会清除缓存，所以要在 B 加载期间让 A 渲染，A 会和 B 一起等待，再读到 B 的结果
      loadB: async () => {
        act(() => change(1));
        await wait(10);
        act(() => change(2));
        await waitFor(() => loaded && rendered === 2);
      },
    };
  };

  test('persist 中首次加载失败后，使用同一个 key 的其他组件加载成功，数据和状态一起更新', async () => {
    const { key, ref, loadB, unmount } = setupShared(() => request('失败', true), () => request('数据'));
    await waitFor(() => !!ref.current);
    expect(pick(ref.current!)).toEqual({ data: null, loading: false, successful: false, error: '失败' });
    // 清除失败的结果，B 才会重新请求
    clearSuspenseError(key);
    await loadB();
    // React 17 中 A 不会和 B 一起等待，读不到 B 的结果，数据和状态都不变
    expect(pick(ref.current!)).toEqual(reactMajor > 17
      ? { data: '数据', loading: false, successful: true, error: null }
      : { data: null, loading: false, successful: false, error: '失败' });
    unmount();
  });

  test.each([false, true])('persist 中组件自己的请求还在进行时，状态不受其他组件影响，其他组件失败：%s', async (failed) => {
    const { ref, loadB, unmount } = setupShared(undefined, () => request('其他', failed));
    await waitFor(() => !!ref.current);
    let finish: (data: string) => void = () => undefined;
    act(() => { ref.current!.model.race(new Promise<string>((resolve) => { finish = resolve; })); });
    expect(ref.current!.status.loading).toBe(true);
    await loadB();
    expect(pick(ref.current!)).toMatchObject({ loading: true, successful: false, error: null });
    finish('自己');
    await waitFor(() => !ref.current!.status.loading);
    expect(pick(ref.current!)).toEqual({ data: '自己', loading: false, successful: true, error: null });
    unmount();
  });

  test('persist 中组件自己的请求已经成功时，不会变成其他组件的失败状态', async () => {
    const { ref, loadB, unmount } = setupShared(undefined, () => request('失败', true));
    await waitFor(() => !!ref.current);
    act(() => { ref.current!.model.race(request('自己')); });
    await waitFor(() => ref.current!.data === '自己');
    await loadB();
    expect(pick(ref.current!)).toEqual({ data: '自己', loading: false, successful: true, error: null });
    unmount();
  });

  test('传入 control 时，状态仍然由 control 决定', async () => {
    const key = 'suspense-status-control';
    const control = glue<ServiceControl>({ loading: true, successful: false });
    const ref: { current?: Result } = {};
    const Loader = () => {
      const [data] = useModel<any>(null, () => request('数据'), [], { suspense: { key } });
      return <>{data}</>;
    };
    const Controlled = () => {
      const [data, model, status] = useModel<any>(null, () => request('数据'), [], { suspense: { key }, control });
      React.useLayoutEffect(() => { ref.current = { data, model, status }; });
      return null;
    };
    const { unmount } = render(<React.Suspense fallback="加载中"><Loader /><Controlled /></React.Suspense>);
    await waitFor(() => !!ref.current);
    expect(ref.current!.status).toMatchObject({ loading: true, successful: false });
    unmount();
  });
});
