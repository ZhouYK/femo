import glue from '../../src/core/glue';
import runtimeVar from '../../src/core/runtimeVar';

const later = <T>(value: T, time: number) => new Promise<T>((resolve) => {
  setTimeout(() => resolve(value), time);
});

// 只在第一次执行时抛错的回调
const throwOnce = () => {
  let thrown = false;
  return () => {
    if (!thrown) {
      thrown = true;
      throw new Error('callback error');
    }
  };
};

// https://github.com/ZhouYK/femo/issues/65
describe('callback error test', () => {
  afterEach(() => {
    expect(runtimeVar.runtimeDepsModelCollectedMap.size).toBe(0);
    expect(runtimeVar.runtimeRacePromiseContext).toBe('');
  });

  test('sync update works after callback throws', () => {
    const model = glue(0);
    model.onChange(throwOnce());

    expect(() => model(1)).toThrow('callback error');
    model(2);
    expect(model()).toBe(2);
    model(3);
    expect(model()).toBe(3);
  });

  test('upstream model works after downstream callback throws', () => {
    const upstream = glue(0);
    const downstream = glue(0);
    downstream.watch([upstream], (data) => data[0] as number);
    downstream.onChange(throwOnce());

    expect(() => upstream(1)).toThrow('callback error');
    upstream(2);
    expect(upstream()).toBe(2);
    expect(downstream()).toBe(2);
  });

  test('async update works after callback throws', async () => {
    const model = glue(0);
    model.onChange(throwOnce());

    await expect(model(later(1, 5))).rejects.toThrow('callback error');
    await model(later(2, 5));
    expect(model()).toBe(2);
    model(3);
    expect(model()).toBe(3);
  });

  test('sync race still deprecates the pending one when callback throws', async () => {
    const model = glue('init');
    const old = model.race(later('old', 20)).catch(() => 'deprecated');
    model.onChange(throwOnce());

    expect(() => model.race('new')).toThrow('callback error');
    expect(await old).toBe('deprecated');
    expect(model()).toBe('new');
  });

  // https://github.com/ZhouYK/femo/issues/72
  test('nested update should not break chained race', async () => {
    const source = glue(0);
    const other = glue(0);
    const target = glue('init');
    source.onChange((state) => {
      other(state);
      if (state === 1) {
        target.race(later('stale', 20)).catch(() => {});
      }
    });

    await source.race(later(1, 5));
    await source.race(later(2, 5));
    await later(null, 40);
    expect(target()).toBe('init');
  });
});
