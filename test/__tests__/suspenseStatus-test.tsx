import React from 'react';
import { FemoModel, LoadingStatus, ServiceControl } from '../../index';
import { glue, useModel } from '../../src';
import { act, render } from '../utils/react';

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

  const setup = (service: (id: string) => any, options: { model?: FemoModel<any>; } = {}) => {
    count += 1;
    const key = `suspense-status-${count}`;
    const ref: { current?: Result } = {};
    const counts = { requests: 0, commits: 0 };
    let setId: (id: string) => void = () => undefined;
    const Card = ({ id }: { id: string }) => {
      const [data, model, status] = useModel<any>((options.model ?? null) as any, () => {
        counts.requests += 1;
        return service(id);
      }, [id], { suspense: { key } });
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

  test('成功时 successful 为 true', async () => {
    const { ref, counts, unmount } = setup((id) => request(id));
    await waitFor(() => !!ref.current);
    expect(pick(ref.current!)).toEqual({ data: 'a', loading: false, successful: true, error: null });
    await wait(50);
    expect(counts).toEqual({ requests: 1, commits: 1 });
    unmount();
  });

  test('失败时可以拿到 error', async () => {
    const { ref, counts, unmount } = setup(() => request('失败', true));
    await waitFor(() => !!ref.current);
    expect(pick(ref.current!)).toEqual({ data: null, loading: false, successful: false, error: '失败' });
    await wait(50);
    expect(counts.requests).toBe(1);
    unmount();
  });

  test('之后依赖变化，状态会更新', async () => {
    const { ref, setId, unmount } = setup((id) => request(id, id !== 'b'));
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
