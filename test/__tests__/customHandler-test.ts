import { glue } from '../../src';

describe('customHandler test', () => {
  test('customHandler should be called', () => {
    const mockFn = jest.fn((state, data) => {
      return { ...state, ...data };
    });
    const mobilePhone = glue(mockFn, {
      name: '小王',
      number: '17212349851',
    });

    expect(mockFn.mock.calls.length).toBe(0);

    mobilePhone({
      name: '小文',
      number: '10998762345'
    });
    expect(mockFn.mock.calls.length).toBe(1);

    const customMockFn = jest.fn((state, data) => {
      return { ...state, ...data,  flag: 'custom' }
    });

    const data = {
      name: '小天',
      number: '18023482345'
    };
    const returnResult = mobilePhone(data, customMockFn);

    expect(returnResult).toBe(mobilePhone());
    expect(returnResult).toEqual({
      name: '小天',
      number: '18023482345',
      flag: 'custom'
    });
    expect(mockFn.mock.calls.length).toBe(2);
    expect(customMockFn.mock.calls.length).toBe(1);

    expect(customMockFn.mock.calls[0][0]).toEqual({
      name: '小文',
      number: '10998762345'
    });
    expect(customMockFn.mock.calls[0][1]).toEqual(data);
  });
  test('async customHandler test with async', async () => {
    const name = glue('小明');
    const age = glue((_state, data) => {
      return data + 2;
    }, 10);
    const weight = glue(async (_state, data) => {
      return data * 10;
    }, 100);

    const final = await name('入参', async () => {
      return '哈哈哈';
    });
    expect(final).toEqual('哈哈哈');
    expect(name()).toBe('哈哈哈');

    const newAge = await age(5, async (_state, data) => {
      return data + 1;
    });
    expect(newAge).toEqual(7);
    expect(age()).toBe(7);

    const newWeight = await weight(5);
    expect(newWeight).toBe(50);
    expect(weight()).toBe(50);

  });

  test('async customerHandler test with promise', async () => {
    const name = glue('小明');
    const age = glue((_state, data) => {
      return data + 2;
    }, 10);
    const weight = glue(async (_state, data) => {
      return data * 10;
    }, 100);

    const final = name('入参', async () => {
      return '哈哈哈';
    });
    expect(final).toBeInstanceOf(Promise);
    // 异步更新，此时还未执行
    expect(name()).toBe('小明');

    final.then((data: string) => {
      expect(name()).toBe('哈哈哈');
      return Promise.resolve(data);
    }).catch((err: any) => Promise.reject(err))

    await new Promise((resolve) => {
      setTimeout(() => {
        resolve(undefined);
      }, 1000);
    });
    const rejectPromise = name('promise reject', async (s, _d) => {
      try {
        await Promise.reject('promise reject');
        return 'promise reject';
      } catch (err) {
        return s;
      }
    });

    expect(rejectPromise).toBeInstanceOf(Promise);

    const newAge = age(5, async (_state, data) => {
      return data + 1;
    });
    expect(newAge).toBeInstanceOf(Promise);
    expect(age()).toBe(10);

    const newWeight = weight(5);
    expect(newWeight).toBeInstanceOf(Promise);
    expect(weight()).toBe(100);
  })
})
