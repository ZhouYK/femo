import React from 'react';
import { FemoModel } from '../../index';
import { glue, useModel } from '../../src';
import { act, render } from '../utils/react';

const { startTransition, useDeferredValue } = React as any;
const hasTransition = typeof startTransition === 'function';
const testTransition = hasTransition ? test : test.skip;

const wait = (time: number) => new Promise((resolve) => { setTimeout(resolve, time); });

type Source = '各自的 model' | '同一个 model' | '组件内的 model';
const sources: Source[] = ['各自的 model', '同一个 model', '组件内的 model'];

let count = 0;

// 请求由用例控制何时结束，返回的数据带有序号，可以区分是哪一次请求的结果
const setup = async (source: Source, options: { deferred?: boolean } = {}) => {
  count += 1;
  const key = `suspense-persist-${count}`;
  const models: Record<string, FemoModel<any>> = {};
  const requests: { id: string; settle: (error?: Error) => Promise<void>; }[] = [];
  let setId: (id: string) => void = () => undefined;
  let refresh: () => void = () => undefined;

  const getModel = (id: string) => {
    if (source === '组件内的 model') return null;
    const name = source === '各自的 model' ? id : 'shared';
    models[name] = models[name] || glue<any>(null);
    return models[name];
  };

  const Detail = ({ id }: { id: string }) => {
    const [data] = useModel<any>(getModel(id) as any, () => {
      const result = `${id}${requests.length}`;
      return new Promise((resolve, reject) => {
        requests.push({
          id,
          settle: async (error) => {
            if (error) reject(error); else resolve(result);
            await wait(20);
          },
        });
      });
    }, [id], { suspense: { key, persist: true } });
    return <>{String(data)}</>;
  };

  const App = () => {
    const [id, changeId] = React.useState('a');
    const [, update] = React.useState(0);
    setId = changeId;
    refresh = () => update((n) => n + 1);
    const deferredId = options.deferred ? useDeferredValue(id) : id;
    return <React.Suspense fallback="加载中"><Detail id={deferredId} /></React.Suspense>;
  };

  const { container, unmount } = render(<App />);
  await wait(20);
  await requests[0].settle();
  // React 19 会推迟替换 fallback
  await wait(350);
  expect(container.textContent).toBe('a0');

  return {
    requests,
    unmount,
    ids: () => requests.map((r) => r.id).join(),
    text: () => Array.from(container.childNodes).map((n) => ((n as HTMLElement).style?.display === 'none' ? '' : n.textContent)).join(''),
    update: async (id: string) => { act(() => { setId(id); }); await wait(20); },
    transition: async (id: string) => { act(() => { startTransition(() => { setId(id); }); }); await wait(20); },
    refresh: async () => { act(() => { refresh(); }); await wait(20); },
  };
};

describe('suspense.persist：key 不变，依赖变化', () => {
  sources.forEach((source) => {
    testTransition(`${source}：在 startTransition 中改变依赖，只请求一次`, async () => {
      const page = await setup(source);
      await page.transition('b');
      // 等待期间，页面上的旧内容重新渲染
      await page.refresh();
      await page.refresh();
      expect(page.ids()).toBe('a,b');
      expect(page.text()).toBe('a0');
      await page.requests[1].settle();
      await wait(50);
      expect(page.ids()).toBe('a,b');
      expect(page.text()).toBe('b1');
      page.unmount();
    });

    testTransition(`${source}：在 startTransition 中连续切换，显示最后一次的数据`, async () => {
      const page = await setup(source);
      await page.transition('b');
      await page.transition('c');
      expect(page.ids()).toBe('a,b,c');
      await page.requests[1].settle();
      await page.requests[2].settle();
      await wait(50);
      expect(page.ids()).toBe('a,b,c');
      expect(page.text()).toBe('c2');
      page.unmount();
    });
  });

  testTransition('使用 useDeferredValue 改变依赖，只请求一次', async () => {
    const page = await setup('各自的 model', { deferred: true });
    await page.update('b');
    expect(page.text()).toBe('a0');
    await page.requests[1].settle();
    await wait(50);
    expect(page.ids()).toBe('a,b');
    expect(page.text()).toBe('b1');
    page.unmount();
  });

  testTransition('在 startTransition 中加载失败，不会不停地请求，再次切换能恢复', async () => {
    const page = await setup('各自的 model');
    await page.transition('b');
    await page.requests[1].settle(new Error('失败'));
    await wait(50);
    expect(page.ids()).toBe('a,b');
    await page.transition('c');
    await page.requests[2].settle();
    await page.transition('b');
    await page.requests[3].settle();
    await wait(50);
    expect(page.ids()).toBe('a,b,c,b');
    expect(page.text()).toBe('b3');
    page.unmount();
  });

  const modes: ['update' | 'transition', typeof test][] = [['update', test], ['transition', testTransition]];
  modes.forEach(([mode, run]) => {
    [undefined, new Error('失败')].forEach((error) => {
      run(`${mode}：放弃更新后，${error ? '失败' : '成功'}的结果不会残留，再次切换会重新请求`, async () => {
        const page = await setup('各自的 model');
        await page[mode]('b');
        await page.update('a');
        expect(page.text()).toBe('a0');
        await page.requests[1].settle(error);
        await wait(1100);
        expect(page.ids()).toBe('a,b');
        await page[mode]('b');
        expect(page.ids()).toBe('a,b,b');
        await page.requests[2].settle();
        await wait(350);
        expect(page.text()).toBe('b2');
        page.unmount();
      });
    });
  });
});
