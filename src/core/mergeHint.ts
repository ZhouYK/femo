import { isPlainObject } from '../tools';

/**
 * 仅开发模式、merge 策略下使用。race 只保留最后一个，被取代的请求返回的数据会丢失，而且不会报错，所以给出提示。
 * 没有请求正在进行时才判断。满足下面的条件才认为字段丢失，每个 model 只提示一次：
 * - 之后的请求没有返回过这个字段（翻页等情况中，前后请求的字段相同）
 * - 从发出请求到现在，这个字段没有更新过，并且和请求返回的不同
 */
const createMergeHint = () => {
  let hinted = false;
  // 还没有结束的最后一个请求
  let latest: Promise<any> | undefined;
  // race 发出的请求：发出的顺序，以及当时的数据
  let count = 0;
  const requests = new WeakMap<Promise<any>, { order: number; base: any }>();
  // 每个字段最近由第几个请求更新
  const updated = new Map<string, number>();
  // 被取代的请求返回的字段，有多个时只保留最后发出的
  const dropped = new Map<string, { order: number; base: any; value: any }>();

  const check = (state: any) => {
    if (latest || !dropped.size) return;
    // 整个数据已经被替换成其他类型时，之前的字段不再需要
    const lost = isPlainObject(state) ? Array.from(dropped).filter(([key, { order, base, value }]) => (
      !((updated.get(key) || 0) > order) && Object.is(state[key], base) && !Object.is(state[key], value)
    )).map(([key]) => key) : [];
    dropped.clear();
    if (!lost.length) return;
    hinted = true;
    const more = lost.length > 5 ? ` 等 ${lost.length} 个字段` : '';
    try {
      console.warn(`femo: 请求被取代，它返回的 ${lost.slice(0, 5).join('、')}${more} 没有更新到节点。4.0 开始，merge 策略下 race 也只保留最后一个，请确认是否需要这些数据，修改方法见 4.0.0 更新日志中的迁移说明`);
    } catch (e) {
      // 有的项目会让 console.warn 抛错，不能影响数据的更新
    }
  };

  return {
    // 发出请求
    start: (promise: Promise<any>, state: any) => {
      if (hinted) return;
      count += 1;
      requests.set(promise, { order: count, base: state });
      latest = promise;
    },
    // 用同步数据 race，已经更新
    write: (state: any) => {
      if (hinted) return;
      latest = undefined;
      check(state);
    },
    // 请求返回了数据，还没有更新
    resolve: (promise: Promise<any>, data: any, state: any, superseded: boolean) => {
      const request = requests.get(promise);
      if (hinted || !request) return;
      const { order, base } = request;
      if (latest === promise) latest = undefined;
      if (isPlainObject(data)) {
        Object.keys(data).forEach((key) => {
          if (!superseded) updated.set(key, order);
          else if (!((dropped.get(key)?.order || 0) > order)) dropped.set(key, { order, base: base?.[key], value: data[key] });
        });
      } else if (!superseded) {
        // 整个数据都会被替换
        dropped.clear();
      }
      check(state);
    },
    // 请求失败
    reject: (promise: Promise<any>, state: any) => {
      if (hinted || latest !== promise) return;
      latest = undefined;
      check(state);
    },
  };
};

export default createMergeHint;
