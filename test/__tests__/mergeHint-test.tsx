import * as React from 'react';
import { FemoModel } from '../../index';
import {
  genRaceQueue, glue, GlueConflictPolicy, isRaceError, useDerivedStateWithModel, useModel,
} from '../../src';
import { act, isDevelopment, render } from '../utils/react';

const flush = () => new Promise<void>((resolve) => { setTimeout(resolve, 20); });
const later = (value: any, time = 0) => new Promise<any>((resolve) => { setTimeout(() => resolve(value), time); });
const ignore = (promise: any) => { Promise.resolve(promise).catch(() => undefined); };

// merge 策略下，被取代的请求返回的其他字段会丢失，开发模式中给出提示
describe('hint of data dropped by race', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
  afterEach(() => { warn.mockRestore(); });

  // 初始数据中已经有这些字段
  const init = { list: null, total: 0, page: 1 };
  const setup = (policy: 'merge' | 'replace' = 'merge') => {
    const model = glue<any>(init);
    model.config({ updatePolicy: GlueConflictPolicy[policy] });
    return model;
  };
  // 提示中丢失的字段
  const fields = () => warn.mock.calls.map(([message]) => /它返回的 (.*) 没有更新/.exec(message)?.[1]);
  const devTest = isDevelopment ? test : test.skip;

  const dropped: [string, (model: FemoModel<any>) => any][] = [
    ['requests of different fields', (model) => {
      ignore(model.race(later({ list: 1, total: 1 })));
      ignore(model.race(later({ user: 1 })));
    }],
    ['the later request completes first', (model) => {
      ignore(model.race(later({ list: 1, total: 1 }, 10)));
      ignore(model.race(later({ user: 1 })));
    }],
    ['race with data', (model) => {
      ignore(model.race(later({ page: 1, list: 1, total: 1 })));
      model.race({ page: 2 });
    }],
    ['data in a promise', (model) => {
      ignore(model.race(later({ page: 1, list: 1, total: 1 })));
      ignore(model.race(Promise.resolve({ page: 2 })));
    }],
    ['components', (model) => {
      const Item = ({ data }: { data: any }) => {
        useModel(model, () => later(data), []);
        return null;
      };
      render(<><Item data={{ list: 1, total: 1 }} /><Item data={{ user: 1 }} /></>);
    }],
    ['derived hook', (model) => {
      const Item = () => {
        useDerivedStateWithModel<any>(model, () => ({ keyword: 1 }), []);
        return null;
      };
      ignore(model.race(later({ list: 1, total: 1 })));
      render(<Item />);
    }],
    // 返回了完整的数据，但是其他字段是旧的
    ['race with the whole state', (model) => {
      ignore(model.race(later({ list: 1, total: 1 })));
      model.race((state: any) => ({ ...state, page: 2 }));
    }],
    ['service returns the current state', (model) => {
      const Item = ({ service }: { service: (state: any) => any }) => {
        useModel(model, service, []);
        return null;
      };
      render(<><Item service={() => later({ list: 1, total: 1 })} /><Item service={(state) => state} /></>);
    }],
    ['derived hook updates the whole state', async (model) => {
      let setKeyword: (keyword: number) => void = () => undefined;
      const Item = () => {
        const [keyword, set] = React.useState(1);
        setKeyword = set;
        useModel(model, () => later({ list: 1, total: 1 }, 15), []);
        useDerivedStateWithModel<any>(model, (state) => ({ ...state, keyword }), [keyword]);
        return null;
      };
      render(<Item />);
      await later(undefined, 5);
      act(() => setKeyword(2));
    }],
    ['the last request fails', (model) => {
      ignore(model.race(later({ list: 1, total: 1 })));
      ignore(model.race(later(0, 5).then(() => { throw new Error('failed'); })));
    }],
    ['the last request fails, the same fields are updated before', async (model) => {
      await model.race(later({ list: 0, total: 0 }));
      ignore(model.race(later({ list: 1, total: 1 })));
      ignore(model.race(later(0, 5).then(() => { throw new Error('failed'); })));
    }],
    // 第一个请求已经返回，第二个一直没有返回
    ['race with data while the later request is pending', async (model) => {
      ignore(model.race(later({ list: 1, total: 1 })));
      ignore(model.race(new Promise(() => undefined)));
      await later(undefined, 5);
      model.race({ page: 2 });
    }],
    ['an earlier request without these data completes first', (model) => {
      ignore(model.race(later({ list: null, total: 0 })));
      ignore(model.race(later({ list: 1, total: 1 }, 10)));
      ignore(model.race(later({ page: 2 }, 20)));
    }],
    ['an earlier request without these data completes later', (model) => {
      ignore(model.race(later({ list: null, total: 0 }, 10)));
      ignore(model.race(later({ list: 1, total: 1 })));
      ignore(model.race(later({ page: 2 }, 20)));
    }],
    ['the last request returns race of the same model', (model) => {
      const Item = () => {
        useModel(model, () => model.race(later({ list: 1, total: 1 })), []);
        return null;
      };
      render(<Item />);
    }],
    // 在其他 model 的 onChange 中请求，再次更新时没有新的请求
    ['chained request is cancelled by the next update', (model) => {
      const source = glue(0);
      source.onChange((value) => { if (value === 1) ignore(model.race(later({ list: 1, total: 1 }))); });
      source.race(1);
      source.race(2);
    }],
  ];
  dropped.forEach(([name, run]) => {
    devTest(name, async () => {
      await run(setup());
      await later(undefined, 40);
      expect(fields()).toEqual(['list、total']);
    });
  });

  devTest('only once for each model', async () => {
    const model = setup();
    for (let i = 1; i < 3; i += 1) {
      ignore(model.race(later({ list: i })));
      ignore(model.race(later({ user: i })));
      // eslint-disable-next-line no-await-in-loop
      await flush();
    }
    expect(fields()).toEqual(['list']);
  });

  devTest('only a few fields are listed', async () => {
    const model = setup();
    ignore(model.race(later({
      a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 1,
    })));
    model.race({ page: 2 });
    await flush();
    expect(fields()).toEqual(['a、b、c、d、e 等 7 个字段']);
  });

  // 有的项目会让 console.warn 抛错
  devTest('data is updated when console.warn throws', async () => {
    warn.mockImplementation(() => { throw new Error('warn'); });
    const model = setup();
    const first = model.race(later({ list: 1 })).catch((e) => isRaceError(e));
    const last = model.race(later({ user: 1 }, 5));
    expect(await last).toEqual({ ...init, user: 1 });
    expect(await first).toBe(true);
    expect(warn).toBeCalledTimes(1);
  });

  // 直接使用 ES 产物，并且没有替换 process.env.NODE_ENV。只有 merge 策略才需要判断是不是开发模式
  test('synchronous race works without process', () => {
    const { env } = process;
    Object.defineProperty(process, 'env', { configurable: true, get: () => { throw new ReferenceError('process is not defined'); } });
    try {
      const model = glue(0);
      model.race(1);
      expect(model()).toBe(1);
    } finally {
      Object.defineProperty(process, 'env', {
        configurable: true, enumerable: true, writable: true, value: env,
      });
    }
  });

  const silent: [string, (model: FemoModel<any>) => any][] = [
    ['the same fields', (model) => {
      ignore(model.race(later({ list: 1, page: 1 })));
      ignore(model.race(later({ list: 2, page: 2 })));
    }],
    ['fields are requested again', (model) => {
      ignore(model.race(later({ list: 1 })));
      ignore(model.race(later({ list: 1, user: 1 })));
    }],
    ['requests one after another', async (model) => {
      await model.race(later({ list: 1 }));
      await model.race(later({ user: 1 }));
    }],
    ['updates without race', (model) => {
      ignore(model.race(later({ list: 1 }, 10)));
      model({ page: 1 });
      ignore(model(later({ user: 1 })));
    }],
    ['other updates completed while the last request is pending', async (model) => {
      await model.race(later({ user: 1 }));
      ignore(model.race(later({ list: 1 })));
      ignore(model.race(later({ list: 2 }, 15)));
      ignore(model(later({ page: 1 }, 5)));
    }],
    ['optional and unchanged fields', (model) => {
      ignore(model.race(later({ list: 1, cursor: undefined, page: 1 })));
      ignore(model.race(later({ list: 2 })));
    }],
    ['the last request returns the same value as before', async (model) => {
      ignore(model.race(later({ list: 1, total: 1 })));
      await model.race(later({ list: 2, total: 0 }));
      // 之后的请求和它们无关
      ignore(model.race(later({ user: 1 })));
      ignore(model.race(later({ user: 2 })));
    }],
    ['a slow request completes after the same fields are updated by a later one', async (model) => {
      ignore(model.race(later({ list: 1, total: 1 }, 15)));
      await model.race(later({ list: null, total: 0 }));
      model.race({ page: 2 });
    }],
    ['an earlier request fails while the last one is pending', (model) => {
      ignore(model.race(later({ list: 1 })));
      ignore(model.race(later(0, 5).then(() => { throw new Error('failed'); })));
      ignore(model.race(later({ list: 2 }, 15)));
    }],
    ['the last request returns null', (model) => {
      ignore(model.race(later({ list: 1 })));
      ignore(model.race(later(null)));
    }],
    ['the later request returns null first', (model) => {
      ignore(model.race(later({ list: 1 }, 10)));
      ignore(model.race(later(null)));
    }],
    ['the later request returns an array first', (model) => {
      ignore(model.race(later({ rows: 1 }, 10)));
      ignore(model.race(later([])));
    }],
    ['fields are updated in other ways', async (model) => {
      ignore(model.race(later({ list: 1 }, 10)));
      model.race({ page: 2 });
      await model(later({ list: 2 }));
    }],
    ['updates managed by genRaceQueue', async (model) => {
      await model.race(later({ page: 2 }));
      const queue = genRaceQueue();
      [1, 2].forEach((rows) => {
        const promise = model(later({ rows }, rows));
        queue.push(promise);
        ignore(promise);
      });
    }],
    ['StrictMode', (model) => {
      const Item = () => <>{useModel(model, () => later({ list: 1 }), [])[0].list}</>;
      render(<React.StrictMode><Item /><Item /></React.StrictMode>);
    }],
    ['data is not an object', (model) => {
      ignore(model.race(later([1])));
      ignore(model.race(later([2])));
    }],
    ['the superseded request fails', (model) => {
      ignore(model.race(later(0).then(() => { throw new Error('failed'); })));
      ignore(model.race(later({ user: 1 })));
    }],
  ];
  silent.forEach(([name, run]) => {
    test(`no hint: ${name}`, async () => {
      await run(setup());
      await later(undefined, 40);
      expect(warn).not.toBeCalled();
    });
  });

  test('no hint with replace policy', async () => {
    await Promise.all(dropped.map(([, run]) => run(setup('replace'))));
    await later(undefined, 40);
    expect(warn).not.toBeCalled();
  });

  (isDevelopment ? test.skip : test)('no hint in production', async () => {
    await Promise.all(dropped.map(([, run]) => run(setup())));
    await later(undefined, 40);
    expect(warn).not.toBeCalled();
  });
});
