import React from 'react';
import { clearSuspenseError, glue, Inject, useModel } from '../../src';
import { useSuspenseCache } from '../../src/core/suspenseCache';
import { act, render } from '../utils/react';

const wait = (time: number) => new Promise((resolve) => { setTimeout(resolve, time); });
const { Suspense } = React;

let count = 0;
const getKey = () => {
  count += 1;
  return `suspense-cleanup-${count}`;
};

const getText = (node: Node): string => {
  if (node.nodeType === 3) return node.textContent || '';
  if ((node as HTMLElement).style?.display === 'none') return '';
  return Array.from(node.childNodes).map(getText).join('');
};

const waitForText = async (container: HTMLElement, expected: string) => {
  for (let t = 0; t < 1500 && getText(container) !== expected; t += 10) await wait(10); // eslint-disable-line no-await-in-loop
  expect(getText(container)).toBe(expected);
};

const createRequest = (delays: Record<string, number>) => {
  const requests: string[] = [];
  const request = (id: string) => {
    requests.push(id);
    // 不停请求时不再返回，避免用例卡住
    return new Promise<string>((resolve) => { if (requests.length < 30) setTimeout(() => resolve(id.toUpperCase()), delays[id]); });
  };
  return { requests, request };
};

describe('组件卸载时，不会删除其他组件正在加载的缓存', () => {
  const setup = async (initial: (string | null)[], expected: string) => {
    const key = getKey();
    const { requests, request } = createRequest({ a: 200, b: 50 });
    const User = ({ id }: { id: string }) => {
      const [data] = useModel<any>(null, () => request(id), [id], { suspense: { key: `${key}-${id}` } });
      return <>{`${id}:${data}`}</>;
    };
    let setIds: (ids: (string | null)[]) => void = () => undefined;
    const App = () => {
      const [ids, change] = React.useState(initial);
      setIds = change;
      // eslint-disable-next-line react/no-array-index-key
      return <>{ids.map((id, i) => <div key={i}>{id && <Suspense fallback="加载中"><User key={id} id={id} /></Suspense>}</div>)}</>;
    };
    const { container, unmount } = render(<App />);
    await waitForText(container, expected);
    requests.length = 0;
    return { container, unmount, requests, update: (ids: (string | null)[]) => act(() => setIds(ids)) };
  };

  test('两个组件互换参数', async () => {
    const page = await setup(['a', 'b'], 'a:Ab:B');
    page.update(['b', 'a']);
    await waitForText(page.container, 'b:Ba:A');
    await wait(300);
    expect(page.requests.sort()).toEqual(['a', 'b']);
    page.unmount();
  });

  test('关闭已经显示的组件，另一个组件正在加载相同的数据', async () => {
    const page = await setup(['a', null], 'a:A');
    page.update(['a', 'a']);
    await wait(50);
    page.update([null, 'a']);
    await waitForText(page.container, 'a:A');
    await wait(300);
    expect(page.requests).toEqual(['a']);
    page.unmount();
  });

  test('使用 Inject 生成的 key，并且用 React 的 key 重新挂载', async () => {
    const { requests, request } = createRequest({ a: 30, b: 30, c: 30, d: 30 });
    const User = ({ id, suspenseKey }: { id: string; suspenseKey: string }) => {
      const [data] = useModel<any>(null, () => request(id), [id], { suspense: { key: suspenseKey } });
      return <>{`${id}:${data}`}</>;
    };
    const Page = Inject<{ id: string }>(({ id, suspenseKeys }) => (
      <Suspense fallback="加载中"><User key={id} id={id} suspenseKey={suspenseKeys[0]} /></Suspense>
    ))(1);
    const { container, rerender, unmount } = render(<Page id="a" />);
    await waitForText(container, 'a:A');
    for (const id of ['b', 'c', 'd']) {
      rerender(<Page id={id} />);
      await waitForText(container, `${id}:${id.toUpperCase()}`); // eslint-disable-line no-await-in-loop
    }
    await wait(100);
    expect(requests).toEqual(['a', 'b', 'c', 'd']);
    unmount();
  });
});

describe('缓存不会残留', () => {
  let cache: ReturnType<typeof useSuspenseCache>;
  const Cache = () => {
    cache = useSuspenseCache();
    return null;
  };
  const expectRemoved = (key: string) => {
    expect(cache.promises.has(key)).toBe(false);
    expect(cache.deps.has(key)).toBe(false);
  };

  test('挂载后删除结果和依赖', async () => {
    const key = getKey();
    const { request } = createRequest({ a: 20 });
    const User = () => <>{useModel<any>(null, () => request('a'), ['a'], { suspense: { key } })[0]}</>;
    const { container, unmount } = render(<><Cache /><Suspense fallback="加载中"><User /></Suspense></>);
    expect(cache.deps.has(key)).toBe(true);
    await waitForText(container, 'A');
    await wait(50);
    expectRemoved(key);
    unmount();
    expectRemoved(key);
  });

  test('挂载后才由组件自己发出的首次请求', async () => {
    const key = getKey();
    const { requests, request } = createRequest({ a: 20 });
    const control = glue({ loading: false, successful: true, key, data: 'control' } as any);
    let clear: () => void = () => undefined;
    const User = () => {
      const [controlled, setControlled] = React.useState(true);
      clear = () => setControlled(false);
      const [data] = useModel<any>(null, () => request('a'), ['a'], { suspense: { key }, control: controlled ? control : undefined });
      return <>{`${data}`}</>;
    };
    const { container, unmount } = render(<><Cache /><Suspense fallback="加载中"><User /></Suspense></>);
    await wait(30);
    act(() => clear());
    await waitForText(container, 'A');
    expect(requests).toEqual(['a']);
    unmount();
    expectRemoved(key);
  });
});

test('key 相同、依赖不同的组件没有发出请求时，不会让正在加载的组件重新请求', async () => {
  const key = getKey();
  const { requests, request } = createRequest({ a: 30 });
  const Idle = () => {
    useModel<any>(null, () => request('b'), ['b'], { suspense: { key }, autoLoad: false });
    return <>idle</>;
  };
  const User = () => <>{useModel<any>(null, () => request('a'), ['a'], { suspense: { key } })[0]}</>;
  const { container, unmount } = render(<Suspense fallback="加载中"><Idle /><User /></Suspense>);
  await waitForText(container, 'idleA');
  await wait(100);
  expect(requests).toEqual(['a']);
  unmount();
});

// README 中的写法：错误边界放在 Suspense 里面，用 React 的 key 重置
describe('重新挂载时请求失败', () => {
  const setup = () => {
    const key = getKey();
    const requests: string[] = [];
    const failed = new Set(['b']);
    const request = (id: string) => {
      requests.push(id);
      return new Promise<string>((resolve, reject) => {
        setTimeout(() => (failed.has(id) ? reject(new Error('失败')) : resolve(id.toUpperCase())), 30);
      });
    };
    class Boundary extends React.Component<{ onRetry: () => void; children?: React.ReactNode }, { failed: boolean }> {
      static getDerivedStateFromError() {
        return { failed: true };
      }

      constructor(props: any) {
        super(props);
        this.state = { failed: false };
      }

      retry = () => {
        this.props.onRetry();
        this.setState({ failed: false });
      };

      render() {
        return this.state.failed ? <button type="button" onClick={this.retry}>重试</button> : this.props.children;
      }
    }
    const User = ({ id }: { id: string }) => {
      const [user] = useModel<any>(null, () => request(id), [id], { suspense: { key: `${key}-${id}` } });
      if (!user) throw new Error('加载失败');
      return <>{user}</>;
    };
    const Card = ({ id }: { id: string }) => (
      <Suspense fallback="加载中">
        <Boundary key={id} onRetry={() => clearSuspenseError(`${key}-${id}`)}><User id={id} /></Boundary>
      </Suspense>
    );
    return { requests, failed, ...render(<Card id="a" />), Card };
  };

  // React 会输出错误边界捕获的错误；R17 开发模式下，还会通过 window 的 error 事件抛出
  const ignoreError = (e: ErrorEvent) => e.preventDefault();
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    window.addEventListener('error', ignoreError);
  });
  afterEach(() => {
    (console.error as jest.Mock).mockRestore();
    window.removeEventListener('error', ignoreError);
  });

  test('切换到其他参数后正常显示', async () => {
    const { Card, container, rerender, requests, unmount } = setup();
    await waitForText(container, 'A');
    rerender(<Card id="b" />);
    await waitForText(container, '重试');
    rerender(<Card id="a" />);
    await waitForText(container, 'A');
    expect(requests).toEqual(['a', 'b', 'a']);
    unmount();
  });

  test('点击重试会重新请求', async () => {
    const { Card, container, failed, rerender, requests, unmount } = setup();
    await waitForText(container, 'A');
    rerender(<Card id="b" />);
    await waitForText(container, '重试');
    failed.clear();
    act(() => { container.querySelector('button')?.click(); });
    await waitForText(container, 'B');
    expect(requests).toEqual(['a', 'b', 'b']);
    unmount();
  });
});

test('离开后再回来会重新请求', async () => {
  const key = getKey();
  const { requests, request } = createRequest({ a: 20 });
  const User = () => <>{useModel<any>(null, () => request('a'), ['a'], { suspense: { key } })[0]}</>;
  for (let i = 1; i < 4; i += 1) {
    const { container, unmount } = render(<Suspense fallback="加载中"><User /></Suspense>);
    await waitForText(container, 'A'); // eslint-disable-line no-await-in-loop
    await wait(30); // eslint-disable-line no-await-in-loop
    unmount();
    expect(requests.length).toBe(i);
  }
});
