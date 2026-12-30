import React from 'react';
import { FemoModel } from '../../index';
import { glue, useModel } from '../../src';
import { suspenseExpireConfig } from '../../src/hooks/internalHooks/useService';
import { act, reactMajor, render } from '../utils/react';

// React 17 没有这些问题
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

  const useRequest = (name: string) => {
    return useModel<any>(source === '组件外的 model' ? getModel(name) : null as any, () => {
      requests[name] = requests[name] || [];
      const result = `[${name}${requests[name].length}]`;
      return new Promise((resolve, reject) => {
        requests[name].push(async (error) => {
          if (error) reject(error); else resolve(result);
          await wait(20);
        });
      });
    }, [], { suspense: { key: `${prefix}-${name}` } });
  };

  const useLoad = (name: string) => String(useRequest(name)[0]);
  const Item = ({ name }: { name: string }) => <>{useLoad(name)}</>;

  return {
    Item,
    useRequest,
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

describe('首次加载后，在渲染时修改组件外的 model', () => {
  ['同步的 service', '直接更新', '更新原始 model'].forEach((kind) => {
    [1, 2, 3].forEach((size) => {
      testConcurrent(kind + '，' + size + ' 个组件' + (size === 1 ? '，StrictMode' : ''), async () => {
        const { useRequest, getModel, settle, counts } = setup();
        const names = ['a', 'b', 'c'].slice(0, size);
        const Service = ({ name }: { name: string }) => {
          const [, model] = useRequest(name);
          const [data] = useModel(model, (value) => '处理(' + value + ')', []);
          return <>{data}</>;
        };
        const Direct = ({ name }: { name: string }) => {
          const [data, model] = useRequest(name);
          const target = kind === '直接更新' ? model : getModel(name);
          if (String(data).startsWith('[')) target('处理(' + data + ')');
          return <>{model()}</>;
        };
        const Write = kind === '同步的 service' ? Service : Direct;
        const content = <React.Suspense fallback="加载中">{names.map((name) => <Write key={name} name={name} />)}</React.Suspense>;
        const page = await mount(size === 1 ? <React.StrictMode>{content}</React.StrictMode> : content);
        try {
          for (const name of names) {
            // eslint-disable-next-line no-await-in-loop
            await settle(name);
            // eslint-disable-next-line no-await-in-loop
            await wait(50);
          }
          await shown();
          expect(counts()).toBe(names.map((name) => name + '1').join(','));
          expect(page.text()).toBe(names.map((name) => '处理([' + name + '0])').join(''));
          names.forEach((name) => expect(getModel(name)()).toBe('处理([' + name + '0])'));
        } finally {
          page.unmount();
        }
      });
    });
  });

  testConcurrent('同步处理之后、挂载之前有外部更新，仍然重新请求', async () => {
    const { useRequest, getModel, Item, settle, counts } = setup();
    const Reader = () => <>{String(useModel(getModel('a'))[0])}|</>;
    const Content = () => {
      const [, model] = useRequest('a');
      const [data] = useModel(model, (value) => '处理(' + value + ')', []);
      return <>{data}</>;
    };
    const page = await mount(<><Reader /><React.Suspense fallback="加载中"><Content /><Item name="b" /></React.Suspense></>);
    try {
      await settle('a');
      await wait(50);
      expect(getModel('a')()).toBe('处理([a0])');
      act(() => { getModel('a')('其他更新'); });
      await settle('b');
      await wait(50);
      expect(counts()).toBe('a2,b1');
      await settle('a');
      await shown();
      expect(counts()).toBe('a2,b1');
      expect(page.text()).toBe('处理([a1])|处理([a1])[b0]');
      expect(getModel('a')()).toBe('处理([a1])');
    } finally {
      page.unmount();
    }
  });

  const { Activity } = React as any;
  (Activity ? test : test.skip)('隐藏的 Activity 不会把静默更新当成渲染时的写回', async () => {
    const { useRequest, getModel, settle, counts } = setup();
    const Content = () => {
      const [data, model] = useRequest('a');
      if (String(data).startsWith('[')) model('处理(' + data + ')');
      return <>{model()}</>;
    };
    const content = () => <React.Suspense fallback="加载中"><Content /></React.Suspense>;
    const hidden = () => <Activity mode="hidden"><main>{content()}</main></Activity>;
    const first = render(hidden());
    try {
      await wait(500);
      await settle('a');
      await shown();
      expect(first.container.textContent).toBe('处理([a0])');

      getModel('a').silent('其他更新');
      first.rerender(hidden());
      await wait(100);
      expect(first.container.textContent).toBe('其他更新');

      const second = await mount(content());
      try {
        expect(second.text()).toBe('加载中');
        expect(getModel('a')()).toBe('其他更新');
        expect(counts()).toBe('a2');
        await settle('a');
        await shown();
        expect(second.text()).toBe('处理([a1])');
        expect(counts()).toBe('a2');
      } finally {
        second.unmount();
      }
    } finally {
      first.unmount();
    }
  });
});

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

  testConcurrent('先返回的失败了，只会重新请求一次，不会不停地请求', async () => {
    const { Item, settle, counts } = setup();
    const page = await mount(<React.Suspense fallback="加载中"><Item name="a" /><Item name="b" /></React.Suspense>);
    await settle('a', new Error('失败'));
    // 失败的结果很快会清理，React 之后重试时重新请求（React 19 会更早重试）
    await wait(500);
    await settle('b');
    await wait(50);
    expect(counts()).toBe('a2,b1');
    await settle('a');
    await shown();
    expect(page.text()).toBe('[a1][b0]');
    expect(counts()).toBe('a2,b1');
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

  testConcurrent('等待时间超过上限，多请求一次后能显示，不会轮流重新请求', async () => {
    const config = { ...suspenseExpireConfig };
    Object.assign(suspenseExpireConfig, { delay: 20, waitLimit: 2 });
    try {
      const { Item, settle, counts } = setup();
      const page = await mount(<React.Suspense fallback="加载中"><Item name="a" /><Item name="b" /></React.Suspense>);
      // 两个请求都比上限慢，轮流返回
      const order = ['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b', 'a', 'b'];
      for (let i = 0; i < order.length && page.text() === '加载中'; i += 1) {
        await settle(order[i]);
        await wait(130);
      }
      await shown();
      expect(page.text()).toMatch(/^\[a\d\]\[b\d\]$/);
      const settled = counts();
      await wait(200);
      expect(counts()).toBe(settled);
      page.unmount();
    } finally {
      Object.assign(suspenseExpireConfig, config);
    }
  });

  testConcurrent('等待期间 model 有其他更新，会重新请求，页面和 model 一致', async () => {
    const { Item, settle, counts, getModel } = setup();
    const Reader = () => <>{String(useModel(getModel('a'))[0])}</>;
    const page = await mount(<><Reader /><React.Suspense fallback="加载中"><Item name="a" /><Item name="b" /></React.Suspense></>);
    await settle('a');
    await wait(50);
    act(() => { getModel('a')('新'); });
    await wait(20);
    await settle('b');
    await wait(50);
    expect(counts()).toBe('a2,b1');
    await settle('a');
    await shown();
    expect(page.text()).toBe('[a1][a1][b0]');
    expect(getModel('a')()).toBe('[a1]');
    page.unmount();
  });

  testConcurrent('等待期间 model 加载了其他数据，切换回来后显示正确的数据', async () => {
    const model = glue<any>(null);
    let load: (m: any) => void = () => undefined;
    const Slow = React.lazy(() => new Promise<any>((resolve) => { load = resolve; }));
    const requests: number[] = [];
    const User = ({ id }: { id: number }) => {
      const [data] = useModel<any>(model, () => {
        requests.push(id);
        return wait(20).then(() => `用户${id}`);
      }, [id], { suspense: { key: `suspense-first-load-user-${id}` } });
      return <>{data}</>;
    };
    let change: (id: number) => void = () => undefined;
    const App = () => {
      const [id, setId] = React.useState(1);
      change = setId;
      return <React.Suspense fallback="加载中"><User key={id} id={id} /><Slow /></React.Suspense>;
    };
    const page = await mount(<App />);
    await wait(80);
    act(() => { change(2); });
    await wait(80);
    act(() => { change(1); });
    await wait(80);
    load({ default: () => <>慢</> });
    await shown();
    expect(page.text()).toBe('用户1慢');
    expect(requests).toEqual([1, 2, 1]);
    page.unmount();
  });

  testConcurrent('key 不变，等待期间依赖变化，并且 service 同步返回，显示新的数据', async () => {
    let load: (m: any) => void = () => undefined;
    const Slow = React.lazy(() => new Promise<any>((resolve) => { load = resolve; }));
    const User = ({ id }: { id: number }) => {
      const [data] = useModel<any>(null, () => (id === 1 ? wait(20).then(() => '用户1') : `用户${id}`), [id], { suspense: { key: 'suspense-first-load-sync' } });
      return <>{data}</>;
    };
    let change: (id: number) => void = () => undefined;
    const App = () => {
      const [id, setId] = React.useState(1);
      change = setId;
      return <React.Suspense fallback="加载中"><User id={id} /><Slow /></React.Suspense>;
    };
    const page = await mount(<App />);
    await wait(80);
    act(() => { change(2); });
    await wait(20);
    load({ default: () => <>慢</> });
    await shown();
    expect(page.text()).toBe('用户2慢');
    page.unmount();
  });
});

describe('首次加载的缓存不影响已经挂载的组件', () => {
  testConcurrent('key 相同的组件正在加载时，已经挂载的组件重新渲染，数据不变', async () => {
    const { Item, settle, useLoad, counts } = setup('组件内的 model');
    let refresh: () => void = () => undefined;
    const Mounted = () => {
      const [n, update] = React.useState(0);
      refresh = () => update((v) => v + 1);
      return <>{useLoad('a')}第{n}次</>;
    };
    let open: () => void = () => undefined;
    const App = () => {
      const [opened, setOpened] = React.useState(false);
      open = () => setOpened(true);
      return (
        <>
          <React.Suspense fallback="加载中"><Mounted /></React.Suspense>
          {opened && <React.Suspense fallback="加载中"><Item name="a" /><Item name="b" /></React.Suspense>}
        </>
      );
    };
    const page = await mount(<App />);
    await settle('a');
    await shown();
    act(() => { open(); });
    await wait(20);
    await settle('a');
    await wait(50);
    act(() => { refresh(); });
    await wait(20);
    expect(page.text()).toBe('[a0]第1次加载中');
    await settle('b');
    await shown();
    expect(page.text()).toBe('[a0]第1次[a1][b0]');
    expect(counts()).toBe('a2,b1');
    page.unmount();
  });

  testConcurrent('在 startTransition 中更换 React 的 key 重新加载，只请求一次', async () => {
    const { Item, settle, counts } = setup();
    let reload: () => void = () => undefined;
    const App = () => {
      const [id, setId] = React.useState(0);
      reload = () => (React as any).startTransition(() => setId((v) => v + 1));
      return <React.Suspense fallback="加载中"><Item key={id} name="a" /></React.Suspense>;
    };
    const page = await mount(<App />);
    await settle('a');
    await shown();
    act(() => { reload(); });
    await wait(20);
    await settle('a');
    await shown();
    expect(page.text()).toBe('[a1]');
    expect(counts()).toBe('a2');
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

  testConcurrent('放弃加载后，其他请求一直没有结束，缓存也会被清理', async () => {
    const config = { ...suspenseExpireConfig };
    Object.assign(suspenseExpireConfig, { delay: 50, waitLimit: 2 });
    try {
      const { Item, settle, counts } = setup();
      const page = await mount(<React.Suspense fallback="加载中"><Item name="a" /><Item name="b" /></React.Suspense>);
      await settle('a');
      page.unmount();
      await wait(300);
      const next = await mount(<React.Suspense fallback="加载中"><Item name="a" /></React.Suspense>);
      expect(counts()).toBe('a2,b1');
      await settle('a');
      await settle('b');
      next.unmount();
    } finally {
      Object.assign(suspenseExpireConfig, config);
    }
  });

  // React 17 也需要保证
  [false, true].forEach((pending) => {
    test(`加载失败后，在错误边界中重试会重新请求${pending ? '，不受其他请求影响' : ''}`, async () => {
      const { Item, useLoad, settle, counts } = setup('组件内的 model');
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const Content = () => {
        const data = useLoad('a');
        if (data === 'null') throw new Error('没有数据');
        return <>{data}</>;
      };
      let retry: () => void = () => undefined;
      class Boundary extends React.Component<any, { failed: boolean; }> {
        constructor(props: any) {
          super(props);
          this.state = { failed: false };
          retry = () => this.setState({ failed: false });
        }

        static getDerivedStateFromError() { return { failed: true }; }

        render() { return this.state.failed ? '出错了' : this.props.children; }
      }
      const page = await mount(
        <>
          <Boundary><React.Suspense fallback="加载中"><Content /></React.Suspense></Boundary>
          {pending && <React.Suspense fallback="等待"><Item name="b" /></React.Suspense>}
        </>,
      );
      await settle('a', new Error('失败'));
      await shown();
      const rest = pending ? '等待' : '';
      expect(page.text()).toBe(`出错了${rest}`);
      act(() => { retry(); });
      await wait(20);
      expect(counts()).toBe(pending ? 'a2,b1' : 'a2');
      await settle('a');
      await shown();
      expect(page.text()).toBe(`[a1]${rest}`);
      page.unmount();
      error.mockRestore();
    });
  });
});

describe('首次渲染之后，缓存不会覆盖 model 的更新', () => {
  sources.forEach((source) => {
    // React 17 中，挂起的组件不要使用组件外的 model
    const run = source === '组件内的 model' ? test : testConcurrent;
    const load = async (key: string, useContent: (args: any[]) => string) => {
      const model = glue<any>(null);
      const Content = () => {
        const result = useModel<any>(source === '组件外的 model' ? model : null as any, () => wait(20).then(() => '原始'), [], { suspense: { key: `suspense-first-load-${key}-${source}` } });
        return <>{useContent(result as any)}</>;
      };
      const page = await mount(<React.Suspense fallback="加载中"><Content /></React.Suspense>);
      await wait(30);
      await shown();
      const text = page.text();
      page.unmount();
      return text;
    };

    run(`${source}：对同一个 model 再使用同步的 service`, async () => {
      expect(await load('derive', ([, model]) => useModel<any>(model, (s: any) => `处理(${s})`, [])[0])).toBe('处理(原始)');
    });

    run(`${source}：渲染时更新 model`, async () => {
      expect(await load('update', ([data, model]) => {
        if (data === '原始') model('处理后');
        return model();
      })).toBe('处理后');
    });
  });

  (((React as any).Activity) ? test : test.skip)('在隐藏的 Activity 中加载后更新 model', async () => {
    const { Activity } = React as any;
    const { Item, getModel, settle, counts } = setup();
    const Reader = () => <>{String(useModel(getModel('a'))[0])}|</>;
    let show: () => void = () => undefined;
    const App = () => {
      const [visible, setVisible] = React.useState(false);
      show = () => setVisible(true);
      return <><Reader /><Activity mode={visible ? 'visible' : 'hidden'}><React.Suspense fallback="加载中"><span><Item name="a" /></span></React.Suspense></Activity></>;
    };
    const { container, unmount } = render(<App />);
    await wait(500);
    await settle('a');
    await shown();
    act(() => { getModel('a')('新'); });
    await wait(20);
    act(() => { show(); });
    await shown();
    expect(container.textContent).toBe('新|新');
    expect(getModel('a')()).toBe('新');
    expect(counts()).toBe('a1');
    unmount();
  });
});

describe('多个请求都失败', () => {
  sources.forEach((source) => {
    testConcurrent(`${source}：失败的时间不同，不会一直重新请求`, async () => {
      const counts: Record<string, number> = { a: 0, b: 0 };
      const models: Record<string, FemoModel<any>> = { a: glue<any>('空'), b: glue<any>('空') };
      const Item = ({ name, time }: { name: string; time: number; }) => {
        const [data] = useModel<any>(source === '组件外的 model' ? models[name] : '空' as any, () => {
          counts[name] += 1;
          return wait(time).then(() => { throw new Error('失败'); });
        }, [], { suspense: { key: `suspense-first-load-fail-${source}-${name}` } });
        return <>{data}</>;
      };
      const { container, unmount } = render(<React.Suspense fallback="加载中"><Item name="a" time={200} /><Item name="b" time={400} /></React.Suspense>);
      await wait(2600);
      expect(container.textContent).toBe('空空');
      const total = counts.a + counts.b;
      expect(total).toBeLessThanOrEqual(6);
      await wait(700);
      expect(counts.a + counts.b).toBe(total);
      unmount();
    });
  });

  [
    [100, 3000],
    [3000, 100],
    [100, 10000],
  ].forEach(([timeA, timeB]) => {
    testConcurrent(`快的请求刚好约 100 毫秒失败时（${timeA} / ${timeB}），不会不停地重新请求`, async () => {
      const counts: Record<string, number> = { a: 0, b: 0 };
      const models: Record<string, FemoModel<any>> = { a: glue<any>('空'), b: glue<any>('空') };
      const Item = ({ name, time }: { name: string; time: number; }) => {
        const [data] = useModel<any>(models[name], () => {
          counts[name] += 1;
          return wait(time).then(() => { throw new Error('失败'); });
        }, [], { suspense: { key: `suspense-first-load-fast-fail-${timeA}-${timeB}-${name}` } });
        return <>{data}</>;
      };
      const { container, unmount } = render(<React.Suspense fallback="加载中"><Item name="a" time={timeA} /><Item name="b" time={timeB} /></React.Suspense>);
      try {
        const deadline = Date.now() + Math.max(timeA, timeB) * 3 + 5000;
        while (container.textContent !== '空空' && Date.now() < deadline) {
          // eslint-disable-next-line no-await-in-loop
          await wait(50);
        }
        expect(container.textContent).toBe('空空');
        const totalA = counts.a;
        const totalB = counts.b;
        expect(totalA).toBeLessThanOrEqual(6);
        expect(totalB).toBeLessThanOrEqual(6);
        await wait(500);
        expect(counts.a).toBe(totalA);
        expect(counts.b).toBe(totalB);
      } finally {
        unmount();
      }
    }, 40000);
  });

  testConcurrent('其他请求很慢时，在错误边界中连续重试，每次都会重新请求', async () => {
    const { Item, useLoad, settle, counts } = setup('组件内的 model');
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const Content = () => {
      const data = useLoad('a');
      if (data === 'null') throw new Error('没有数据');
      return <>{data}</>;
    };
    let retry: () => void = () => undefined;
    class Boundary extends React.Component<any, { failed: boolean; }> {
      constructor(props: any) {
        super(props);
        this.state = { failed: false };
        retry = () => this.setState({ failed: false });
      }

      static getDerivedStateFromError() { return { failed: true }; }

      render() { return this.state.failed ? '出错了' : this.props.children; }
    }
    const page = await mount(
      <>
        <Boundary><React.Suspense fallback="加载中"><Content /></React.Suspense></Boundary>
        <React.Suspense fallback="等待"><Item name="b" /></React.Suspense>
      </>,
    );
    for (let i = 1; i <= 4; i += 1) {
      expect(counts()).toBe(`a${i},b1`);
      await settle('a', new Error('失败'));
      await shown();
      expect(page.text()).toBe('出错了等待');
      act(() => { retry(); });
      await wait(20);
    }
    expect(counts()).toBe('a5,b1');
    await settle('a');
    await settle('b');
    page.unmount();
    error.mockRestore();
  });
});

describe('等待期间 model 更新多次', () => {
  const slow = () => {
    let load: () => void = () => undefined;
    const Slow = React.lazy(() => new Promise<{ default: React.ComponentType }>((resolve) => { load = () => resolve({ default: () => <>慢</> }); }));
    return { Slow, load: async () => { load(); await wait(50); } };
  };

  testConcurrent('每次更新后都重新请求，页面和 model 一致', async () => {
    const { Item, getModel, settle, counts } = setup();
    const [one, two] = [slow(), slow()];
    const Reader = () => <>{String(useModel(getModel('a'))[0])}|</>;
    const page = await mount(<><Reader /><React.Suspense fallback="加载中"><Item name="a" /><one.Slow /><two.Slow /></React.Suspense></>);
    await settle('a');
    await wait(50);
    act(() => { getModel('a')('更新1'); });
    await one.load();
    await settle('a');
    await wait(50);
    act(() => { getModel('a')('更新2'); });
    await two.load();
    await settle('a');
    await shown();
    expect(page.text()).toBe('[a2]|[a2]慢慢');
    expect(getModel('a')()).toBe('[a2]');
    expect(counts()).toBe('a3');
    page.unmount();
  });

  testConcurrent('多次切换加载的数据，显示最后一次的', async () => {
    const model = glue<any>(null);
    const { Slow, load } = slow();
    const requests: number[] = [];
    let change: (id: number) => void = () => undefined;
    const User = ({ id }: { id: number }) => <>{String(useModel<any>(model, () => { requests.push(id); return wait(20).then(() => `用户${id}`); }, [id], { suspense: { key: `suspense-first-load-switch-${id}` } })[0])}</>;
    const Reader = () => <>{String(useModel(model)[0])}|</>;
    const App = () => {
      const [id, setId] = React.useState(1);
      change = setId;
      return <React.Suspense fallback="加载中"><User key={id} id={id} /><Slow /></React.Suspense>;
    };
    const page = await mount(<><Reader /><App /></>);
    for (const id of [2, 1, 2, 1]) {
      await wait(60);
      act(() => { change(id); });
    }
    await wait(60);
    await load();
    await shown();
    expect(page.text()).toBe('用户1|用户1慢');
    expect(model()).toBe('用户1');
    expect(requests.length).toBeLessThanOrEqual(6);
    page.unmount();
  });
});
