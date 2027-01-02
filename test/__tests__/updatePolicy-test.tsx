import * as React from 'react';
import { genRaceQueue, glue, GlueConflictPolicy, isRaceError, useModel } from '../../src';
import { render } from '../utils/react';

const flush = () => new Promise<void>((resolve) => { setTimeout(resolve, 20); });

const defer = () => {
  let resolve: (value: any) => void = () => undefined;
  let reject: (error: any) => void = () => undefined;
  const promise = new Promise<any>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

// 请求的结果：成功时是数据，被取代时是 superseded，失败时是错误信息
const settle = (promise: Promise<any>) => promise.catch((e: any) => (isRaceError(e) ? 'superseded' : e.message));

type Policy = 'replace' | 'merge';

// 两种策略的竞争规则相同，只是更新数据的方式不同
describe.each<Policy>(['replace', 'merge'])('race with %s policy', (policy) => {
  const setup = (initState: any) => {
    const model = glue<any>(initState);
    model.config({ updatePolicy: GlueConflictPolicy[policy] });
    return model;
  };
  // 在 prev 的基础上更新 data 后的数据
  const updated = (prev: any, data: any) => (policy === 'merge' ? { ...prev, ...data } : data);

  // 三个请求的所有结束顺序和成功、失败组合
  test('only the last request takes effect', async () => {
    const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    const cases = orders.reduce<{ order: number[]; failed: boolean[] }[]>((acc, order) => acc.concat(
      Array.from({ length: 8 }, (_, bits) => ({ order, failed: [0, 1, 2].map((i) => Boolean(bits & (1 << i))) })),
    ), []);

    await Promise.all(cases.map(async ({ order, failed }) => {
      const init = { init: 1 };
      const model = setup(init);
      const onChange = jest.fn();
      model.onChange(onChange);
      const requests = [defer(), defer(), defer()];
      const results = requests.map(({ promise }) => settle(model.race(promise)));

      for (let i = 0; i < order.length; i += 1) {
        const index = order[i];
        if (failed[index]) requests[index].reject(new Error('failed'));
        else requests[index].resolve({ [index]: 1 });
        // eslint-disable-next-line no-await-in-loop
        await flush();
      }
      const expected = failed[2] ? init : updated(init, { 2: 1 });
      expect({ order, failed, state: model(), results: await Promise.all(results) }).toEqual({
        order, failed, state: expected, results: ['superseded', 'superseded', failed[2] ? 'failed' : expected],
      });
      expect(onChange).toBeCalledTimes(failed[2] ? 0 : 1);
    }));
  });

  test('the last request does not wait for the earlier ones', async () => {
    const model = setup({ init: 1 });
    const pending = settle(model.race(defer().promise));
    const last = defer();
    const result = model.race(last.promise);
    last.resolve({ page: 2 });
    expect(await result).toEqual(updated({ init: 1 }, { page: 2 }));
    expect(model()).toEqual(updated({ init: 1 }, { page: 2 }));
    expect(await Promise.race([pending, flush().then(() => 'pending')])).toBe('pending');
  });

  test('race with data supersedes pending requests', async () => {
    const model = setup({ page: 0 });
    const request = defer();
    const result = settle(model.race(request.promise));
    model.race({ page: 2 });
    request.resolve({ page: 1, list: 1 });
    expect(await result).toBe('superseded');
    expect(model()).toEqual({ page: 2 });
  });

  // 不使用 race 的更新不处理竞争，谁后完成就以谁的数据为准
  test('updates without race do not supersede pending requests', async () => {
    const model = setup({ page: 0 });
    const request = defer();
    const result = settle(model.race(request.promise));
    const plain = defer();
    const plainResult = model(plain.promise);
    model({ page: 2, user: 1 });
    model.silent({ page: 3, user: 1 });
    expect(model()).toEqual({ page: 3, user: 1 });

    request.resolve({ page: 1, list: 1 });
    const loaded = updated({ page: 3, user: 1 }, { page: 1, list: 1 });
    expect(await result).toEqual(loaded);
    plain.resolve({ count: 1 });
    await plainResult;
    expect(model()).toEqual(updated(loaded, { count: 1 }));
  });

  test('later updates are not overwritten by a completed request', async () => {
    const model = setup({ page: 0 });
    await model.race(Promise.resolve({ page: 1 }));
    const request = defer();
    const result = model.race(request.promise);
    model({ page: 2 });
    request.resolve({ list: 1 });
    await result;
    expect(model()).toEqual(updated({ page: 2 }, { list: 1 }));
  });

  test('model is reset while a request is pending', async () => {
    const model = setup({ page: 0 });
    const request = defer();
    model({ page: 1, user: 1 });
    const result = model.race(request.promise);
    model.reset();
    request.resolve({ list: 1 });
    await result;
    expect(model()).toEqual(updated(policy === 'merge' ? { page: 0, user: 1 } : {}, { list: 1 }));
  });

  test('genRaceQueue only keeps the last update', async () => {
    const model = setup({ init: 1 });
    const queue = genRaceQueue();
    const requests = [defer(), defer()];
    const results = requests.map(({ promise }) => {
      const result = model(promise);
      queue.push(result);
      return settle(result);
    });
    requests[1].resolve({ user: 1 });
    await flush();
    requests[0].resolve({ list: 1 });
    expect(await Promise.all(results)).toEqual(['superseded', updated({ init: 1 }, { user: 1 })]);
    expect(model()).toEqual(updated({ init: 1 }, { user: 1 }));
  });

  test('partial data updated without race does not supersede its own request', async () => {
    const model = setup({ list: [] });
    const request = defer();
    const result = settle(model.race(async () => {
      const first = await Promise.resolve([1]);
      model({ list: first });
      return { list: [...first, ...(await request.promise)] };
    }));
    await flush();
    expect(model()).toEqual({ list: [1] });
    request.resolve([2, 3]);
    expect(await result).toEqual({ list: [1, 2, 3] });
  });

  test('policy changed while a request is pending', async () => {
    const model = setup({ init: 1 });
    const request = defer();
    const result = model.race(request.promise);
    model.config({ updatePolicy: policy === 'merge' ? 'replace' : 'merge' });
    const superseded = defer();
    const supersededResult = settle(result);
    const last = model.race(superseded.promise);
    superseded.resolve({ page: 1 });
    // 以更新数据时的策略为准
    expect(await last).toEqual(policy === 'merge' ? { page: 1 } : { init: 1, page: 1 });
    request.resolve({ page: 0 });
    expect(await supersededResult).toBe('superseded');
  });

  test('component shows the data of the last request', async () => {
    const model = setup({ init: 1 });
    const requests: Record<string, ReturnType<typeof defer>> = { A: defer(), B: defer() };
    const status: Record<string, string> = {};
    const Item: React.FC<{ id: string }> = ({ id }) => {
      const [data, , { loading, successful, error }] = useModel<any>(model, () => requests[id].promise);
      status[id] = [JSON.stringify(data), loading && 'loading', successful && 'successful', error && error.message].filter(Boolean).join('|');
      return null;
    };
    render(<><Item id="A" /><Item id="B" /></>);

    requests.A.reject(new Error('failed'));
    await flush();
    expect(status).toEqual({ A: '{"init":1}|loading', B: '{"init":1}|loading' });

    requests.B.resolve({ b: 1 });
    await flush();
    const expected = `${JSON.stringify(updated({ init: 1 }, { b: 1 }))}|successful`;
    expect(status).toEqual({ A: expected, B: expected });
  });
});

test('component keeps the data and shows the error when the last request fails', async () => {
  const model = glue<any>({ keep: 1 });
  model.config({ updatePolicy: GlueConflictPolicy.merge });
  const requests: Record<string, ReturnType<typeof defer>> = { A: defer(), B: defer() };
  const status: Record<string, string> = {};
  const Item: React.FC<{ id: string }> = ({ id }) => {
    const [data, , { loading, successful, error }] = useModel<any>(model, () => requests[id].promise);
    status[id] = [JSON.stringify(data), loading && 'loading', successful && 'successful', error && error.message].filter(Boolean).join('|');
    return null;
  };
  render(<><Item id="A" /><Item id="B" /></>);
  requests.A.resolve({ a: 1 });
  await flush();
  requests.B.reject(new Error('failed'));
  await flush();
  // 错误只出现在最后一个组件中
  expect(status).toEqual({ A: '{"keep":1}', B: '{"keep":1}|failed' });
  expect(model()).toEqual({ keep: 1 });
});

// 需要同时请求多个字段时，合成一个请求
test('requests combined in one race', async () => {
  const model = glue<any>({ init: 1 });
  model.config({ updatePolicy: GlueConflictPolicy.merge });
  await model.race(async () => {
    const [list, user] = await Promise.all([Promise.resolve([1]), Promise.resolve('user')]);
    return { list, user };
  });
  expect(model()).toEqual({ init: 1, list: [1], user: 'user' });
});
