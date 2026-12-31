import * as React from 'react';
import { StrictMode, Suspense, useState } from 'react';
import { glue, useModel } from '../../src';
import { act, render } from '../utils/react';

const wait = (time = 20) => new Promise<void>((resolve) => { setTimeout(resolve, time); });
// 手动结束的请求，不依赖时间
const defer = () => {
  let resolve: (value: any) => void = () => undefined;
  const promise = new Promise<any>((r) => { resolve = r; });
  return { promise, resolve };
};

// 切换依赖时，状态在渲染期间更新。渲染被重复执行或者放弃时，更新不能丢失
describe('status updated in a render which is repeated or discarded', () => {
  const setup = (service: (id: number) => any) => {
    const model = glue('');
    return ({ id }: { id: number }) => {
      const [data, , { loading, successful }] = useModel<string>(model, () => service(id), [id]);
      return <>{[data, loading && 'loading', successful && 'successful'].filter(Boolean).join('|')}</>;
    };
  };
  // id 为 1 时请求，其他的有缓存
  const setupCached = () => {
    const request = defer();
    return { request, Item: setup((id) => (id === 1 ? request.promise : 'cached')) };
  };

  test('StrictMode, data is cached while the previous request is pending', async () => {
    const { request, Item } = setupCached();
    const { container, rerender } = render(<StrictMode><Item id={1} /></StrictMode>);
    await wait();
    expect(container.textContent).toBe('loading');
    rerender(<StrictMode><Item id={2} /></StrictMode>);
    expect(container.textContent).toBe('cached');
    request.resolve('request');
    await wait();
    expect(container.textContent).toBe('cached');
  });

  test('StrictMode, data is cached after the previous request is completed', async () => {
    const { request, Item } = setupCached();
    const { container, rerender } = render(<StrictMode><Item id={1} /></StrictMode>);
    request.resolve('request');
    await wait();
    expect(container.textContent).toBe('request|successful');
    rerender(<StrictMode><Item id={2} /></StrictMode>);
    expect(container.textContent).toBe('cached');
  });

  test('StrictMode, a new request', async () => {
    const requests = [defer(), defer()];
    const Item = setup((id) => requests[id - 1].promise);
    const { container, rerender } = render(<StrictMode><Item id={1} /></StrictMode>);
    requests[0].resolve('data1');
    await wait();
    rerender(<StrictMode><Item id={2} /></StrictMode>);
    expect(container.textContent).toBe('data1|loading');
    requests[1].resolve('data2');
    await wait();
    expect(container.textContent).toBe('data2|successful');
  });

  const { startTransition } = React as any;
  const transitionTest = startTransition ? test : test.skip;
  // id 为 2 时挂起，直到 ready
  const setupTransition = (Item: React.ComponentType<{ id: number }>) => {
    const other = defer();
    let ready = false;
    const Other = ({ id }: { id: number }) => {
      if (id === 2 && !ready) throw other.promise;
      return null;
    };
    const result = {
      setId: (() => undefined) as (id: number) => void,
      resume: () => { ready = true; other.resolve(undefined); },
      App: () => {
        const [id, set] = useState(1);
        result.setId = set;
        return <Suspense fallback="fallback"><Item id={id} /><Other id={id} /></Suspense>;
      },
    };
    return result;
  };

  transitionTest('transition suspended by another component', async () => {
    const { Item } = setupCached();
    const transition = setupTransition(Item);
    const { container } = render(<transition.App />);
    await wait();
    act(() => startTransition(() => transition.setId(2)));
    await wait();
    expect(container.textContent).toBe('loading');
    transition.resume();
    await wait(50);
    expect(container.textContent).toBe('cached');
  });

  // 第一次请求的状态更新在挂起的 transition 中，页面还没有显示，再次请求时需要显示
  transitionTest('request sent again while the transition is suspended', async () => {
    const model = glue('');
    const requests = [defer(), defer()];
    let count = 0;
    let send: () => void = () => undefined;
    const Item = () => {
      const [data, , { service, loading }] = useModel<string>(model, () => {
        count += 1;
        return requests[count - 1].promise;
      }, [], { autoLoad: false });
      send = () => { (service as any)().catch(() => undefined); };
      return <>{data}{loading ? 'loading' : 'idle'}</>;
    };
    const transition = setupTransition(Item);
    const { container } = render(<transition.App />);
    await wait();
    act(() => startTransition(() => {
      transition.setId(2);
      send();
    }));
    await wait();
    expect(container.textContent).toBe('idle');
    act(() => send());
    await wait();
    expect(container.textContent).toBe('loading');
    requests[1].resolve('data');
    transition.resume();
    await wait(50);
    expect(container.textContent).toBe('dataidle');
  });
});
