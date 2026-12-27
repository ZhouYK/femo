import * as React from 'react';
import { glue, useModel } from '../../src';
import { act, render } from '../utils/react';

const later = <T, >(value: T, time: number) => new Promise<T>((resolve) => {
  setTimeout(() => resolve(value), time);
});

// 普通的异步更新不处理竞争，重叠时以最后完成的为准，页面需要和 model 保持一致
describe('overlapped async updates without race', () => {
  const setup = () => {
    const model = glue<any>(0);
    const onCommit = jest.fn();
    let cloned: any;
    const App = () => {
      const [state, clonedModel] = useModel(model);
      cloned = clonedModel;
      React.useLayoutEffect(() => { onCommit(state); });
      return <>{state}</>;
    };
    const { container } = render(<App />);
    return { model, onCommit, container, update: (value: any) => cloned(value) };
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

  test('a single update commits once for loading and once for data', async () => {
    const { onCommit, container, update } = setup();
    onCommit.mockClear();
    act(() => { update(later(1, 10)); });
    await later(undefined, 60);
    expect(container.textContent).toBe('1');
    expect(onCommit.mock.calls).toEqual([[0], [1]]);
  });
});
