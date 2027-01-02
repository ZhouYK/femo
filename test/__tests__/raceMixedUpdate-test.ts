import { GlueConflictPolicy } from '../../src/core/constants';
import genRaceQueue, { isRaceError } from '../../src/core/genRaceQueue';
import glue from '../../src/core/glue';

const later = <T>(value: T, time: number) => new Promise<T>((resolve) => {
  setTimeout(() => resolve(value), time);
});

// https://github.com/ZhouYK/femo/issues/66
describe('race mixed with plain async update test', () => {
  test('replace should ignore promise which is not in the queue', () => {
    const queue = genRaceQueue();
    const inQueue = Promise.resolve(1);
    const outside = Promise.resolve(2);
    queue.push(inQueue);

    queue.replace(outside);
    expect(queue.__UNSAFE__getQueue()).toEqual([inQueue]);
    queue.replace(outside, null);
    expect(queue.__UNSAFE__getQueue()?.[0]).toBe(inQueue);
  });

  test('plain async update fulfilled', async () => {
    const model = glue('init');
    const old = model.race(later('old', 60)).catch(() => 'deprecated');
    await model(later('plain', 5));
    const latest = model.race(later('new', 10));

    expect(await latest).toBe('new');
    expect(await old).toBe('deprecated');
    expect(model()).toBe('new');
  });

  test('plain async update rejected', async () => {
    const model = glue('init');
    const old = model.race(later('old', 60)).catch(() => 'deprecated');
    await expect(model(later('', 5).then(() => Promise.reject(new Error('failed'))))).rejects.toThrow('failed');
    const latest = model.race(later('new', 10));

    expect(await latest).toBe('new');
    expect(await old).toBe('deprecated');
    expect(model()).toBe('new');
  });

  test('merge policy', async () => {
    const model = glue<Record<string, number>>({ x: 0 });
    model.config({ updatePolicy: GlueConflictPolicy.merge });
    const first = model.race(later({ x: 1, z: 1 }, 60)).catch((e) => e);
    await model(later({ y: 1 }, 5));
    const second = model.race(later({ x: 2 }, 10));

    expect(await second).toEqual({ x: 2, y: 1 });
    expect(isRaceError(await first)).toBe(true);
    expect(model()).toEqual({ x: 2, y: 1 });
  });
});
