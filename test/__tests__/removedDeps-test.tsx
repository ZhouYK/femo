import React, { useEffect, useLayoutEffect, useState } from 'react';
import { glue, useDerivedState, useDerivedStateWithModel } from '../../src';
import { FemoModel } from '../../index';
import { modelToCallbacksMap } from '../../src/core/unsubscribe';
import { act, reactMajor, render, renderHook } from '../utils/react';

const wait = (time: number) => new Promise((resolve) => { setTimeout(resolve, time); });

type Hook = (callback: (state?: any) => any, deps: any[]) => [any, FemoModel<any>];
const hooks: [string, Hook][] = [
  ['useDerivedState', (callback, deps) => {
    const [value, model] = useDerivedState(callback, deps);
    return [value, model as FemoModel<any>];
  }],
  ['useDerivedStateWithModel', (callback, deps) => {
    const [model] = useState(() => glue<any>(''));
    const [value] = useDerivedStateWithModel(model, callback, deps);
    return [value, model];
  }],
];

// https://github.com/ZhouYK/femo/issues/109
describe.each(hooks)('移除依赖中的 model：%s', (_name, useDerived) => {
  const createModels = (): Record<string, FemoModel<string>> => ({ a: glue('a0'), b: glue('b0') });

  test('更换依赖后，之前的 model 更新不再触发计算和渲染', () => {
    const models = createModels();
    const callback = jest.fn();
    let renders = 0;
    const { result, unmount } = renderHook(() => {
      const [id, setId] = useState('a');
      renders += 1;
      const [value, model] = useDerived(() => {
        callback();
        return models[id]();
      }, [models[id]]);
      return { value, model, setId };
    });

    act(() => { result.current.setId('b'); });
    expect(result.current.value).toBe('b0');
    expect(modelToCallbacksMap.has(models.a)).toBe(false);

    const calls = callback.mock.calls.length;
    const prevRenders = renders;
    act(() => { models.a('a1'); });
    expect(callback).toHaveBeenCalledTimes(calls);
    expect(renders).toBe(prevRenders);
    expect(result.current.value).toBe('b0');
    expect(result.current.model()).toBe('b0');

    act(() => { models.b('b1'); });
    expect(result.current.value).toBe('b1');

    act(() => { result.current.setId('a'); });
    expect(result.current.value).toBe('a1');
    act(() => { models.a('a2'); });
    expect(result.current.value).toBe('a2');

    unmount();
    expect(modelToCallbacksMap.has(models.a)).toBe(false);
    expect(modelToCallbacksMap.has(models.b)).toBe(false);
  });

  test('依赖减少后，移除的 model 不再参与计算', () => {
    const x = glue(1);
    const y = glue(100);
    const { result } = renderHook(() => {
      const [both, setBoth] = useState(true);
      const [value] = useDerived(() => (both ? x() + y() : x()), both ? [x, y] : [x]);
      return { value, setBoth };
    });
    expect(result.current.value).toBe(101);

    act(() => { result.current.setBoth(false); });
    act(() => { y(200); });
    expect(result.current.value).toBe(1);

    act(() => { x(2); });
    expect(result.current.value).toBe(2);
  });

  test.each([
    ['useEffect', useEffect],
    ['useLayoutEffect', useLayoutEffect],
  ])('切换时在 %s 中清空之前的 model，仍然显示新的数据', async (_effect, useClear) => {
    const models = createModels();
    let setId: (id: string) => void = () => undefined;
    const Child = ({ id }: { id: string }) => {
      useClear(() => () => { models[id]('空'); }, [id]);
      return null;
    };
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      const [value] = useDerived(() => models[id](), [models[id]]);
      return <>{value}<Child id={id} /></>;
    };
    const { container } = render(<App />);
    act(() => setId('b'));
    await wait(20);
    expect(models.a()).toBe('空');
    expect(container.textContent).toBe('b0');
  });

  test('切换时清空之前的 model，累积的数据不会重复', () => {
    const models: Record<string, FemoModel<string[]>> = { a: glue(['a1']), b: glue(['b1']) };
    const callback = jest.fn();
    let setId: (id: string) => void = () => undefined;
    const Child = ({ id }: { id: string }) => {
      useLayoutEffect(() => () => { models[id]([]); }, [id]);
      return null;
    };
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      const [value] = useDerived((state?: any) => {
        callback();
        return [...(state || []), ...models[id]()];
      }, [models[id]]);
      return <>{value.join()}<Child id={id} /></>;
    };
    const { container } = render(<App />);
    callback.mockClear();
    act(() => setId('b'));
    expect(callback).toHaveBeenCalledTimes(1);
    expect(container.textContent?.match(/b1/g)).toHaveLength(1);
  });

  test('切换时更新之前的 model 后，手动写入派生 model 的数据不会被覆盖', () => {
    const models = createModels();
    let setId: (id: string) => void = () => undefined;
    let derived: any;
    const Child = ({ id, model }: { id: string; model: FemoModel<any> }) => {
      useLayoutEffect(() => {
        if (id !== 'b') return;
        models.a('空');
        model('手动');
      }, [id]);
      return null;
    };
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      const [value, model] = useDerived(() => models[id](), [models[id]]);
      derived = model;
      return <>{value}<Child id={id} model={model} /></>;
    };
    const { container } = render(<App />);
    act(() => setId('b'));
    expect(container.textContent).toBe('手动');
    expect(derived()).toBe('手动');
  });

  if (reactMajor >= 18) {
    // 不使用 transition，切换时显示加载中
    const renderLoading = () => {
      const models = createModels();
      const renders: string[] = [];
      let setId: (id: string) => void = () => undefined;
      let finish: () => void = () => undefined;
      const Lazy = React.lazy(() => new Promise<{ default: () => null }>((resolve) => {
        finish = () => resolve({ default: () => null });
      }));
      const View = React.memo(({ id }: { id: string }) => {
        const [value] = useDerived(() => models[id](), [models[id]]);
        renders.push(`${id}:${value}`);
        return <i>{value}</i>;
      });
      const App = () => {
        const [id, set] = useState('a');
        setId = set;
        return <React.Suspense fallback="加载中"><View id={id} />{id === 'b' ? <Lazy /> : null}</React.Suspense>;
      };
      const { container } = render(<App />);
      return {
        models,
        renders,
        text: () => container.querySelector('i')?.textContent,
        setId: (id: string) => act(() => setId(id)),
        finish: () => finish(),
      };
    };

    test('加载中返回后再次切换，显示最新的数据并继续更新', async () => {
      const { models, text, setId, finish } = renderLoading();
      setId('b');
      await wait(30);
      setId('a');
      await wait(400);
      models.b('b1');
      await wait(30);

      setId('b');
      await wait(30);
      finish();
      await wait(500);
      expect(text()).toBe('b1');
      models.b('b2');
      await wait(50);
      expect(text()).toBe('b2');
    });

    test('加载中时之前的依赖更新，不会用它的数据渲染', async () => {
      const { models, renders, text, setId, finish } = renderLoading();
      setId('b');
      await wait(30);
      models.a('a1');
      await wait(30);
      finish();
      await wait(500);
      expect(text()).toBe('b0');
      expect(renders).not.toContain('b:a1');
    });

    const { startTransition } = React as any;

    const renderPending = () => {
      const models = createModels();
      let setId: (id: string) => void = () => undefined;
      let finish: () => void = () => undefined;
      const Lazy = React.lazy(() => new Promise<{ default: () => null }>((resolve) => {
        finish = () => resolve({ default: () => null });
      }));
      const App = () => {
        const [id, set] = useState('a');
        setId = set;
        const [value] = useDerived(() => models[id](), [models[id]]);
        return <><i>{value}</i>{id === 'b' ? <Lazy /> : null}</>;
      };
      const { container } = render(<React.Suspense fallback="加载中"><App /></React.Suspense>);
      return { models, container, setId: (id: string) => setId(id), finish: () => finish() };
    };

    test('transition 挂起时，页面上的依赖仍然能更新，放弃切换后也正常', async () => {
      const { models, container, setId } = renderPending();
      startTransition(() => setId('b'));
      await wait(50);
      expect(container.textContent).toBe('a0');

      models.a('a1');
      await wait(50);
      expect(container.textContent).toBe('a1');

      setId('a');
      await wait(50);
      expect(container.textContent).toBe('a1');
      models.a('a2');
      await wait(50);
      expect(container.textContent).toBe('a2');

      models.b('b1');
      await wait(50);
      expect(container.textContent).toBe('a2');
      expect(modelToCallbacksMap.has(models.b)).toBe(false);
    });

    test('放弃切换后，没有显示过的依赖更新，仍然显示原来的数据', async () => {
      const { models, container, setId } = renderPending();
      startTransition(() => setId('b'));
      await wait(50);
      setId('a');
      await wait(50);

      models.b('b1');
      await wait(50);
      expect(container.textContent).toBe('a0');
      expect(modelToCallbacksMap.has(models.b)).toBe(false);
      models.a('a1');
      await wait(50);
      expect(container.textContent).toBe('a1');
    });

    test('transition 挂起时之前的依赖更新过，完成后显示新的数据', async () => {
      const { models, container, setId, finish } = renderPending();
      startTransition(() => setId('b'));
      await wait(50);
      models.a('a1');
      await wait(50);

      finish();
      await wait(100);
      expect(container.textContent).toBe('b0');
      models.a('a2');
      await wait(50);
      expect(container.textContent).toBe('b0');
    });

    test('StrictMode 中更换依赖', () => {
      const models = createModels();
      let setId: (id: string) => void = () => undefined;
      const App = () => {
        const [id, set] = useState('a');
        setId = set;
        const [value] = useDerived(() => models[id](), [models[id]]);
        return <>{value}</>;
      };
      const { container } = render(<React.StrictMode><App /></React.StrictMode>);
      act(() => setId('b'));
      act(() => { models.a('a1'); });
      expect(container.textContent).toBe('b0');
      act(() => { models.b('b1'); });
      expect(container.textContent).toBe('b1');
    });
  }
});
