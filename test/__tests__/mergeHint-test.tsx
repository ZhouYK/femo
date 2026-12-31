import * as React from 'react';
import { FemoModel } from '../../index';
import { glue, GlueConflictPolicy, useDerivedStateWithModel, useModel } from '../../src';
import { isDevelopment, render } from '../utils/react';

const flush = () => new Promise<void>((resolve) => { setTimeout(resolve, 20); });
const later = (value: any, time = 0) => new Promise<any>((resolve) => { setTimeout(() => resolve(value), time); });
const ignore = (promise: any) => { Promise.resolve(promise).catch(() => undefined); };

// merge 策略下，被取代的请求返回的其他字段会丢失，开发模式中给出提示
describe('hint of data dropped by race', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
  afterEach(() => { warn.mockRestore(); });

  const setup = (policy: 'merge' | 'replace' = 'merge') => {
    const model = glue<any>({});
    model.config({ updatePolicy: GlueConflictPolicy[policy] });
    return model;
  };
  // 提示中丢失的字段
  const fields = () => warn.mock.calls.map(([message]) => /它返回的 (.*) 没有更新/.exec(message)?.[1]);
  const devTest = isDevelopment ? test : test.skip;

  const dropped: [string, (model: FemoModel<any>) => void][] = [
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
  ];
  dropped.forEach(([name, run]) => {
    devTest(name, async () => {
      run(setup());
      await flush();
      expect(fields()).toEqual(['list、total']);
    });
  });

  devTest('only once for each model', async () => {
    const model = setup();
    for (let i = 0; i < 2; i += 1) {
      ignore(model.race(later({ list: i })));
      ignore(model.race(later({ user: i })));
      // eslint-disable-next-line no-await-in-loop
      await flush();
    }
    expect(fields()).toEqual(['list']);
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
      await flush();
      expect(warn).not.toBeCalled();
    });
  });

  test('no hint with replace policy', async () => {
    dropped.forEach(([, run]) => run(setup('replace')));
    await flush();
    expect(warn).not.toBeCalled();
  });

  (isDevelopment ? test.skip : test)('no hint in production', async () => {
    dropped.forEach(([, run]) => run(setup()));
    await flush();
    expect(warn).not.toBeCalled();
  });
});
