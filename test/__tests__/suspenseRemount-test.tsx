import React from 'react';
import { FemoModel } from '../../index';
import { glue, useModel } from '../../src';
import { act, reactMajor, render } from '../utils/react';

const { startTransition } = React as any;
const hasTransition = typeof startTransition === 'function';

const wait = (time: number) => new Promise((resolve) => { setTimeout(resolve, time); });
const delays: Record<string, number> = { a: 20, b: 300, c: 20 };

let count = 0;

// README 中代替 suspense.persist 的写法
const setup = (useUser: (id: string, key: string, request: (id: string) => Promise<string>) => string, suspended = true) => {
  count += 1;
  const key = `suspense-remount-${count}`;
  const requests: string[] = [];
  const request = (id: string) => {
    requests.push(id);
    // 不停请求时不再返回，避免用例卡住
    return new Promise<string>((resolve) => { if (requests.length < 30) setTimeout(() => resolve(id.toUpperCase()), delays[id]); });
  };
  // 出现过的内容，用来检查中间有没有显示其他参数的数据
  const committed = new Set<string>();
  let setId: (id: string) => void = () => undefined;
  const User = ({ id }: { id: string }) => {
    const text = useUser(id, `${key}-${id}`, request);
    React.useLayoutEffect(() => { committed.add(text); });
    return <>{text}</>;
  };
  const App = () => {
    const [id, changeId] = React.useState('a');
    setId = changeId;
    return suspended
      ? <React.Suspense fallback="加载中"><User key={id} id={id} /></React.Suspense>
      : <User id={id} />;
  };
  const { container, unmount } = render(<App />);
  const text = () => Array.from(container.childNodes).map((n) => ((n as HTMLElement).style?.display === 'none' ? '' : n.textContent)).join('');
  const waitForText = async (expected: string) => {
    for (let t = 0; t < 1500 && text() !== expected; t += 10) await wait(10); // eslint-disable-line no-await-in-loop
    expect(text()).toBe(expected);
  };
  return {
    requests,
    committed,
    unmount,
    text,
    waitForText,
    update: async (id: string, transition = false) => {
      act(() => { if (transition) startTransition(() => setId(id)); else setId(id); });
      await wait(60);
    },
  };
};

const getModels = () => {
  const models: Record<string, FemoModel<any>> = {};
  return (id: string) => {
    models[id] = models[id] || glue<any>(null);
    return models[id];
  };
};

describe('用 React 的 key 重新挂载', () => {
  const sources: Record<string, () => Parameters<typeof setup>[0]> = {
    '组件内的 model': () => (id, key, request) => {
      const [data] = useModel<any>(null, () => request(id), [id], { suspense: { key } });
      return `${id}:${data}`;
    },
    '每个参数一个 model': () => {
      const getModel = getModels();
      return (id, key, request) => {
        const [data] = useModel<any>(getModel(id), () => request(id), [id], { suspense: { key } });
        return `${id}:${data}`;
      };
    },
  };
  Object.keys(sources).forEach((name) => {
    [false, true].forEach((transition) => {
      // React 17 中，挂起的组件使用组件外的 model 时可能无限渲染（#103）
      const run = (transition && !hasTransition) || (reactMajor < 18 && name !== '组件内的 model') ? test.skip : test;
      const title = `${name}，${transition ? '使用' : '不使用'} startTransition`;

      run(`${title}：每次切换只请求一次`, async () => {
        const page = setup(sources[name]());
        await page.waitForText('a:A');
        await page.update('b', transition);
        await wait(100);
        expect(page.text()).toBe(transition ? 'a:A' : '加载中');
        await page.waitForText('b:B');
        expect(page.requests).toEqual(['a', 'b']);
        page.unmount();
      });

      run(`${title}：快速切换，显示最后一次的数据`, async () => {
        const page = setup(sources[name]());
        await page.waitForText('a:A');
        // b 还没有返回就切换回 a
        await page.update('b', transition);
        await page.update('a', transition);
        await wait(600);
        expect(page.text()).toBe('a:A');
        // b 还没有返回时切换到 c，显示后再切换回 b
        await page.update('b', transition);
        await page.update('c', transition);
        await page.waitForText('c:C');
        await page.update('b', transition);
        await page.waitForText('b:B');
        await wait(300);
        expect(page.text()).toBe('b:B');
        page.committed.forEach((text) => expect(text).toMatch(/^(a:A|b:B|c:C)$/));
        expect(page.requests.length).toBeLessThan(8);
        page.unmount();
      });
    });
  });

  (reactMajor < 18 ? test.skip : test)('service 返回 model 中已有的数据时，不会再挂起', async () => {
    const getModel = getModels();
    const page = setup((id, key, request) => {
      const [data] = useModel<any>(getModel(id), (state: any) => state ?? request(id), [id], { suspense: { key } });
      return `${id}:${data}`;
    });
    await page.waitForText('a:A');
    await page.update('b');
    await page.waitForText('b:B');
    await page.update('a');
    expect(page.text()).toBe('a:A');
    expect(page.requests).toEqual(['a', 'b']);
    page.unmount();
  });
});

test('不使用 suspense，用 loading 判断', async () => {
  const page = setup((id, _key, request) => {
    const [data, , { loading }] = useModel<any>(null, () => request(id), [id]);
    return loading ? '加载中' : `${id}:${data}`;
  }, false);
  await page.waitForText('a:A');
  await page.update('b');
  expect(page.text()).toBe('加载中');
  await page.update('a');
  await wait(500);
  expect(page.text()).toBe('a:A');
  await page.update('b');
  await page.update('c');
  await page.waitForText('c:C');
  await page.update('b');
  await page.waitForText('b:B');
  page.committed.forEach((text) => expect(text).toMatch(/^(a:A|b:B|c:C|加载中)$/));
  page.unmount();
});
