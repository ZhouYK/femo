import React from 'react';
import { FemoModel } from '../../index';
import { glue, useModel } from '../../src';
import { act, reactMajor, render } from '../utils/react';

// React 17 挂起时保留组件的状态，没有这些问题
const testConcurrent = reactMajor >= 18 ? test : test.skip;

const wait = (time: number) => new Promise((resolve) => { setTimeout(resolve, time); });

type Source = '组件外的 model' | '组件内的 model';
const sources: Source[] = ['组件外的 model', '组件内的 model'];

let count = 0;

// 请求由用例控制何时结束，返回的数据带有序号，可以区分是哪一次请求的结果
const setup = (source: Source = '组件外的 model') => {
  count += 1;
  const prefix = `suspense-first-load-${count}`;
  const models: Record<string, FemoModel<any>> = {};
  const requests: Record<string, ((error?: Error) => Promise<void>)[]> = {};
  const getModel = (name: string) => {
    models[name] = models[name] || glue<any>(null);
    return models[name];
  };

  const useLoad = (name: string) => {
    const [data] = useModel<any>(source === '组件外的 model' ? getModel(name) : null as any, () => {
      requests[name] = requests[name] || [];
      const result = `[${name}${requests[name].length}]`;
      return new Promise((resolve, reject) => {
        requests[name].push(async (error) => {
          if (error) reject(error); else resolve(result);
          await wait(20);
        });
      });
    }, [], { suspense: { key: `${prefix}-${name}` } });
    return String(data);
  };

  const Item = ({ name }: { name: string }) => <>{useLoad(name)}</>;

  return {
    Item,
    useLoad,
    getModel,
    settle: (name: string, error?: Error) => requests[name][requests[name].length - 1](error),
    counts: () => Object.keys(requests).sort().map((name) => `${name}${requests[name].length}`).join(),
  };
};

const mount = async (element: any) => {
  const { container, unmount } = render(element);
  await wait(20);
  return {
    unmount,
    text: () => Array.from(container.childNodes).map((n) => ((n as HTMLElement).style?.display === 'none' ? '' : n.textContent)).join(''),
  };
};

// React 19 会推迟替换 fallback
const shown = () => wait(350);

describe('首次加载时，同一个 Suspense 中有多个组件', () => {
  sources.forEach((source) => {
    [['a', 'b'], ['b', 'a']].forEach(([first, second]) => {
      [false, true].forEach((strict) => {
        testConcurrent(`${source}${strict ? '，StrictMode' : ''}：${first} 先返回，都只请求一次`, async () => {
          const { Item, settle, counts } = setup(source);
          const content = <React.Suspense fallback="加载中"><Item name="a" /><Item name="b" /></React.Suspense>;
          const page = await mount(strict ? <React.StrictMode>{content}</React.StrictMode> : content);
          await settle(first);
          await wait(50);
          expect(page.text()).toBe('加载中');
          await settle(second);
          await shown();
          expect(page.text()).toBe('[a0][b0]');
          expect(counts()).toBe('a1,b1');
          page.unmount();
        });
      });
    });

    testConcurrent(`${source}：慢的是其他组件，只请求一次`, async () => {
      const { Item, settle, counts } = setup(source);
      let load: (m: any) => void = () => undefined;
      const Slow = React.lazy(() => new Promise<any>((resolve) => { load = resolve; }));
      const page = await mount(<React.Suspense fallback="加载中"><Item name="a" /><Slow /></React.Suspense>);
      await settle('a');
      await wait(50);
      load({ default: () => <>慢</> });
      await shown();
      expect(page.text()).toBe('[a0]慢');
      expect(counts()).toBe('a1');
      page.unmount();
    });

    testConcurrent(`${source}：同一个组件依次加载两份数据，都只请求一次`, async () => {
      const { useLoad, settle, counts } = setup(source);
      const Both = () => {
        const a = useLoad('a');
        const b = useLoad('b');
        return <>{a}{b}</>;
      };
      const page = await mount(<React.Suspense fallback="加载中"><Both /></React.Suspense>);
      await settle('a');
      await wait(50);
      await settle('b');
      await shown();
      expect(page.text()).toBe('[a0][b0]');
      expect(counts()).toBe('a1,b1');
      page.unmount();
    });
  });

  testConcurrent('先返回的失败了，不会重复请求', async () => {
    const { Item, settle, counts } = setup();
    const page = await mount(<React.Suspense fallback="加载中"><Item name="a" /><Item name="b" /></React.Suspense>);
    await settle('a', new Error('失败'));
    await wait(50);
    await settle('b');
    await shown();
    expect(page.text()).toBe('null[b0]');
    expect(counts()).toBe('a1,b1');
    page.unmount();
  });

  testConcurrent('等待时间超过清理时间，仍然只请求一次', async () => {
    const { Item, settle, counts } = setup();
    const page = await mount(<React.Suspense fallback="加载中"><Item name="a" /><Item name="b" /></React.Suspense>);
    await settle('a');
    await wait(1300);
    await settle('b');
    await shown();
    expect(page.text()).toBe('[a0][b0]');
    expect(counts()).toBe('a1,b1');
    page.unmount();
  });

  testConcurrent('等待期间 model 有其他更新，不会被旧的结果覆盖', async () => {
    const { Item, settle, counts, getModel } = setup();
    const page = await mount(<React.Suspense fallback="加载中"><Item name="a" /><Item name="b" /></React.Suspense>);
    await settle('a');
    await wait(50);
    act(() => { getModel('a')('新'); });
    await wait(20);
    await settle('b');
    await shown();
    expect(page.text()).toBe('新[b0]');
    expect(getModel('a')()).toBe('新');
    expect(counts()).toBe('a1,b1');
    page.unmount();
  });
});

describe('首次加载的缓存不会残留', () => {
  testConcurrent('StrictMode 中只有一个组件时，能正常显示，重新打开会重新请求', async () => {
    const { Item, settle, counts } = setup();
    const element = <React.StrictMode><React.Suspense fallback="加载中"><Item name="a" /></React.Suspense></React.StrictMode>;
    const page = await mount(element);
    await settle('a');
    await shown();
    expect(page.text()).toBe('[a0]');
    expect(counts()).toBe('a1');
    page.unmount();

    const next = await mount(element);
    expect(counts()).toBe('a2');
    await settle('a');
    await shown();
    expect(next.text()).toBe('[a1]');
    next.unmount();
  });

  [undefined, new Error('失败')].forEach((error) => {
    testConcurrent(`数据返回后放弃加载，${error ? '失败' : '成功'}的结果会被清理，重新打开会重新请求`, async () => {
      const { Item, settle, counts } = setup();
      const page = await mount(<React.Suspense fallback="加载中"><Item name="a" /><Item name="b" /></React.Suspense>);
      await settle('a', error);
      await wait(50);
      page.unmount();
      // 其他请求结束后才开始清理
      await settle('b');
      await wait(2200);

      const next = await mount(<React.Suspense fallback="加载中"><Item name="a" /></React.Suspense>);
      expect(counts()).toBe('a2,b1');
      await settle('a');
      await shown();
      expect(next.text()).toBe('[a1]');
      next.unmount();
    });
  });
});
