import * as React from 'react';
import { glue, useModel } from '../../src';
import { act, render } from '../utils/react';

const later = <T, >(value: T, time: number) => new Promise<T>((resolve) => {
  setTimeout(() => resolve(value), time);
});

// 重叠的异步更新可能会先后完成，每次完成后页面都需要和 model 保持一致
describe('overlapped async updates', () => {
  const setup = (initialState: any = 0) => {
    const model = glue<any>(initialState);
    const onCommit = jest.fn();
    let cloned: any;
    const App = () => {
      const [state, clonedModel] = useModel(model);
      cloned = clonedModel;
      React.useLayoutEffect(() => { onCommit(state); });
      return <>{JSON.stringify(state)}</>;
    };
    const { container } = render(<App />);
    return {
      model,
      onCommit,
      container,
      update: (value: any) => cloned(value),
      race: (value: any) => cloned.race(value),
    };
  };

  test('completed in order', async () => {
    const { model, container, update } = setup();
    act(() => {
      update(later(1, 10));
      update(later(2, 60));
    });
    await later(undefined, 120);
    expect(model()).toBe(2);
    expect(container.textContent).toBe('2');
  });

  test('completed in reverse order', async () => {
    const { model, container, update } = setup();
    act(() => {
      update(later(1, 60));
      update(later(2, 10));
    });
    await later(undefined, 120);
    expect(model()).toBe(1);
    expect(container.textContent).toBe('1');
  });

  // merge 策略下，多个 race 不会互相取消
  test('race with merge policy', async () => {
    const { model, onCommit, container, race } = setup({});
    model.config({ updatePolicy: 'merge' });
    onCommit.mockClear();
    act(() => {
      race(later({ a: 1 }, 10));
      race(later({ b: 2 }, 60));
    });
    await later(undefined, 120);
    expect(model()).toEqual({ a: 1, b: 2 });
    expect(container.textContent).toBe('{"a":1,"b":2}');
    // loading 一次，每个请求完成各一次
    expect(onCommit.mock.calls).toEqual([[{}], [{ a: 1 }], [{ a: 1, b: 2 }]]);
  });

  test('a single update commits once for loading and once for data', async () => {
    const { onCommit, container, update } = setup();
    onCommit.mockClear();
    act(() => { update(later(1, 10)); });
    await later(undefined, 60);
    expect(container.textContent).toBe('1');
    expect(onCommit.mock.calls).toEqual([[0], [1]]);
  });
});
