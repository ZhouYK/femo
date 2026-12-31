import * as React from 'react';
import { glue, GlueConflictPolicy, useModel } from '../../src';
import { render } from '../utils/react';

const flush = () => new Promise<void>((resolve) => { setTimeout(resolve, 20); });

const defer = () => {
  let resolve: (value: any) => void = () => undefined;
  let reject: (error: any) => void = () => undefined;
  const promise = new Promise<any>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

const mergeModel = (initState: any) => {
  const model = glue<any>(initState);
  model.config({ updatePolicy: GlueConflictPolicy.merge });
  return model;
};

describe('failed race with merge policy', () => {
  test('data is kept when an earlier request fails first', async () => {
    const model = mergeModel({ init: 1 });
    const first = defer();
    const second = defer();
    const firstResult = model.race(first.promise).catch((e: Error) => e.message);
    const secondResult = model.race(second.promise);

    first.reject(new Error('failed'));
    expect(await firstResult).toBe('failed');
    expect(model()).toEqual({ init: 1 });

    second.resolve({ second: 1 });
    expect(await secondResult).toEqual({ init: 1, second: 1 });
    expect(model()).toEqual({ init: 1, second: 1 });
  });

  test('data of a synchronous race is kept', async () => {
    const model = mergeModel({ init: 1 });
    const first = defer();
    const third = defer();
    const firstResult = model.race(first.promise).catch((e: Error) => e.message);
    const thirdResult = model.race(third.promise);
    model.race({ sync: 1 });

    first.reject(new Error('failed'));
    expect(await firstResult).toBe('failed');
    third.resolve({ third: 1 });
    await thirdResult;
    expect(model()).toEqual({ init: 1, sync: 1, third: 1 });
  });

  // 三个请求的所有结束顺序和成功、失败组合
  test('successful results are merged in the order of requests', async () => {
    const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    const cases = orders.reduce<{ order: number[]; failed: boolean[] }[]>((acc, order) => acc.concat(
      Array.from({ length: 8 }, (_, bits) => ({ order, failed: [0, 1, 2].map((i) => Boolean(bits & (1 << i))) })),
    ), []);

    await Promise.all(cases.map(async ({ order, failed }) => {
      const model = mergeModel({ init: 1 });
      const requests = [defer(), defer(), defer()];
      const results = requests.map(({ promise }) => model.race(promise).catch((e: Error) => e.message));
      const expected = failed.reduce((acc, fail, i) => (fail ? acc : { ...acc, [i]: 1, last: i }), { init: 1 });

      for (let i = 0; i < order.length; i += 1) {
        const index = order[i];
        if (failed[index]) requests[index].reject(new Error('failed'));
        else requests[index].resolve({ [index]: 1, last: index });
        // eslint-disable-next-line no-await-in-loop
        await flush();
      }
      const settled = await Promise.all(results);
      expect({ order, failed, state: model() }).toEqual({ order, failed, state: expected });
      expect(settled.map((r) => r === 'failed')).toEqual(failed);
    }));
  });

  test('component keeps showing the existing data', async () => {
    const model = mergeModel({ init: 1 });
    const requests: Record<string, ReturnType<typeof defer>> = { A: defer(), B: defer() };
    const status: Record<string, string> = {};
    const Item: React.FC<{ id: string }> = ({ id }) => {
      const [data, , { loading, error }] = useModel<any>(model, () => requests[id].promise);
      status[id] = [JSON.stringify(data), loading && 'loading', error && error.message].filter(Boolean).join('|');
      return null;
    };
    render(<><Item id="A" /><Item id="B" /></>);

    requests.A.reject(new Error('failed'));
    await flush();
    expect(status).toEqual({ A: '{"init":1}|failed', B: '{"init":1}|loading' });

    requests.B.resolve({ b: 1 });
    await flush();
    expect(status).toEqual({ A: '{"init":1,"b":1}|failed', B: '{"init":1,"b":1}' });
  });
});
