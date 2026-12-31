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

describe('merge policy: updates made while requests are pending', () => {
  // 前一个请求已经完成，后一个请求完成时，不能再合并一次前一个请求的结果
  const updates: [string, (model: any) => any][] = [
    ['model.race(data)', (model) => model.race({ page: 2 })],
    ['model(data)', (model) => model({ page: 2 })],
    ['model.silent(data)', (model) => model.silent({ page: 2 })],
    ['model(promise)', (model) => model(Promise.resolve({ page: 2 }))],
  ];
  updates.forEach(([name, update]) => {
    test(`${name} is not overwritten by a completed request`, async () => {
      const model = mergeModel({ page: 0 });
      const first = defer();
      const second = defer();
      model.race(first.promise);
      const secondResult = model.race(second.promise);
      first.resolve({ page: 1 });
      await flush();
      expect(model()).toEqual({ page: 1 });

      await update(model);
      expect(model()).toEqual({ page: 2 });

      second.resolve({ list: 1 });
      expect(await secondResult).toEqual({ page: 2, list: 1 });
      expect(model()).toEqual({ page: 2, list: 1 });
    });
  });

  test('reset is not reverted by a completed request', async () => {
    const model = mergeModel({ page: 0 });
    const first = defer();
    const second = defer();
    model.race(first.promise);
    const secondResult = model.race(second.promise);
    first.resolve({ page: 1 });
    await flush();
    model.reset();
    second.resolve({ list: 1 });
    await secondResult;
    expect(model()).toEqual({ page: 0, list: 1 });
  });

  // 同步更新立即生效，不参与排序。还没有完成的请求，仍然会更新它返回的字段
  const syncUpdates: [string, (model: any, data: any) => any][] = [
    ['model.race(data)', (model, data) => model.race(data)],
    ['model(data)', (model, data) => model(data)],
  ];
  syncUpdates.forEach(([name, update]) => {
    test(`${name} does not take precedence over pending requests`, async () => {
      const model = mergeModel({ loading: false });
      const first = defer();
      const second = defer();
      const results = [model.race(first.promise)];
      update(model, { loading: true, page: 2 });
      expect(model()).toEqual({ loading: true, page: 2 });
      results.push(model.race(second.promise));
      first.resolve({ loading: false });
      await flush();
      expect(model()).toEqual({ loading: false, page: 2 });
      second.resolve({ list: 1 });
      await Promise.all(results);
      expect(model()).toEqual({ loading: false, page: 2, list: 1 });
    });
  });

  test('partial data updated inside a request does not hide its final result', async () => {
    const model = mergeModel({ list: [] });
    const request = defer();
    const result = model.race(async () => {
      const first = await Promise.resolve([1]);
      model.race({ list: first });
      return { list: [...first, ...(await request.promise)] };
    });
    await flush();
    expect(model()).toEqual({ list: [1] });
    request.resolve([2, 3]);
    await result;
    expect(model()).toEqual({ list: [1, 2, 3] });
  });

  test('race with a resolved promise is merged after the earlier requests', async () => {
    const model = mergeModel({ page: 0 });
    const request = defer();
    const results = [model.race(request.promise), model.race(Promise.resolve({ page: 2 }))];
    request.resolve({ page: 1, list: 1 });
    await Promise.all(results);
    expect(model()).toEqual({ page: 2, list: 1 });
  });

  test('requests still wait for the earlier ones', async () => {
    const model = mergeModel({});
    const onChange = jest.fn();
    model.onChange(onChange);
    const requests = [defer(), defer(), defer()];
    const results = requests.map(({ promise }) => model.race(promise));
    requests[2].resolve({ key: 3 });
    await flush();
    requests[1].resolve({ key: 2 });
    await flush();
    expect(onChange).toBeCalledTimes(0);
    requests[0].resolve({ key: 1 });
    expect(await Promise.all(results)).toEqual([{ key: 1 }, { key: 2 }, { key: 3 }]);
    expect(onChange.mock.calls).toEqual([[{ key: 1 }], [{ key: 2 }], [{ key: 3 }]]);
  });

  // 后面的请求先完成时，要按发出的顺序依次更新
  test('requests which wait for a failed one are merged in order', async () => {
    const model = mergeModel({});
    const requests = [defer(), defer(), defer(), defer()];
    const results = requests.map(({ promise }) => model.race(promise).catch(() => 'failed'));
    requests[2].resolve({ key: 2 });
    await flush();
    requests[1].resolve({ key: 1 });
    await flush();
    requests[3].resolve({ key: 3 });
    await flush();
    requests[0].reject(new Error('failed'));
    expect(await Promise.all(results)).toEqual(['failed', { key: 1 }, { key: 2 }, { key: 3 }]);
    expect(model()).toEqual({ key: 3 });
  });

  test('component shows the latest data', async () => {
    const model = mergeModel({ page: 0 });
    const first = defer();
    const second = defer();
    let current: any;
    const Item: React.FC = () => {
      const [data, , { loading, successful }] = useModel<any>(model, () => second.promise);
      current = { data, loading, successful };
      return null;
    };
    model.race(first.promise);
    render(<Item />);
    first.resolve({ page: 1 });
    await flush();
    model.race({ page: 2 });
    second.resolve({ list: 1 });
    await flush();
    expect(current).toEqual({ data: { page: 2, list: 1 }, loading: false, successful: true });
  });
});
