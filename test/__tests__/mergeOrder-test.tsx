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

  test('synchronous race takes precedence over earlier requests', async () => {
    const model = mergeModel({ page: 0 });
    const first = defer();
    const second = defer();
    const third = defer();
    const results = [model.race(first.promise), model.race(second.promise)];
    model.race({ page: 'sync' });
    results.push(model.race(third.promise));

    second.resolve({ page: 2, second: 1 });
    first.resolve({ page: 1, first: 1 });
    await flush();
    expect(model()).toEqual({ page: 'sync', first: 1, second: 1 });

    // 之后发出的请求仍然可以更新
    third.resolve({ page: 3 });
    await Promise.all(results);
    expect(model()).toEqual({ page: 3, first: 1, second: 1 });
  });

  test('synchronous race which returns the whole state only protects the changed fields', async () => {
    const model = mergeModel({ page: 0, list: [] });
    const request = defer();
    const result = model.race(request.promise);
    model.race((state: any) => ({ ...state, page: 2 }));
    request.resolve({ page: 1, list: ['data'] });
    await result;
    expect(model()).toEqual({ page: 2, list: ['data'] });
  });

  test('later direct update is kept after a synchronous race', async () => {
    const model = mergeModel({ page: 0 });
    const request = defer();
    const result = model.race(request.promise);
    model.race({ page: 2 });
    model({ page: 3 });
    request.resolve({ page: 1, list: 1 });
    await result;
    expect(model()).toEqual({ page: 3, list: 1 });
  });

  test('direct update does not take precedence over pending requests', async () => {
    const model = mergeModel({ page: 0 });
    const request = defer();
    const result = model.race(request.promise);
    model({ page: 2 });
    request.resolve({ page: 1 });
    await result;
    expect(model()).toEqual({ page: 1 });
  });

  test('state which is not a plain object', async () => {
    // 初始值为空时，请求返回的其他字段不受影响
    const empty = mergeModel(null);
    const emptyRequest = defer();
    const emptyResult = empty.race(emptyRequest.promise);
    empty.race({ page: 2 });
    emptyRequest.resolve({ page: 1, list: 1 });
    await emptyResult;
    expect(empty()).toEqual({ page: 2, list: 1 });

    // 替换掉全部数据后，不会恢复成之前的请求结果
    const user = mergeModel({ id: 0 });
    const userRequest = defer();
    const userResult = user.race(userRequest.promise);
    user.race(null);
    userRequest.resolve({ id: 1 });
    expect(await userResult).toBe(null);
    expect(user()).toBe(null);

    // 请求返回空值时，之后更新的字段保留
    const profile = mergeModel({ page: 0, list: 1 });
    const profileRequest = defer();
    const profileResult = profile.race(profileRequest.promise);
    profile.race({ page: 2 });
    profileRequest.resolve(null);
    await profileResult;
    expect(profile()).toEqual({ page: 2 });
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
    const request = defer();
    let current: any;
    const Item: React.FC = () => {
      const [data, clonedModel, { loading, successful }] = useModel<any>(model, () => request.promise);
      current = { data, clonedModel, loading, successful };
      return null;
    };
    render(<Item />);
    model.race({ page: 2 });
    request.resolve({ page: 1, list: 1 });
    await flush();
    expect(current).toMatchObject({ data: { page: 2, list: 1 }, loading: false, successful: true });
  });
});
