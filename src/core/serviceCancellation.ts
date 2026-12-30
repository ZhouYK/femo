interface ServiceRequest {
  controller: AbortController;
  settled: boolean;
  shared: boolean;
}

const activeResults = new WeakMap<Promise<any>, ServiceRequest>();
const uncancellableResults = new WeakSet<Promise<any>>();
const serviceResults = new WeakMap<Promise<any>, ServiceRequest>();
// 对外返回的 race Promise 可以被其他 model 消费，不能借此转移取消权。
const serviceRaces = new WeakMap<Promise<any>, { request: ServiceRequest; canCancel: () => boolean; scheduled: boolean }>();

export const trackServiceRequest = <T>(result: Promise<T>, controller: AbortController): Promise<T> => {
  const previous = activeResults.get(result);
  const request = { controller, settled: false, shared: uncancellableResults.has(result) || (!!previous && !previous.settled) };
  if (previous && request.shared) previous.shared = true;
  activeResults.set(result, request);
  // 同一份 Promise 被多次返回时，取消底层请求也会影响其他使用者。
  const promise = Promise.resolve(result).then((value) => {
    request.settled = true;
    return value;
  }, (error) => {
    request.settled = true;
    throw error;
  });
  serviceResults.set(promise, request);
  return promise;
};

export const markUncancellableServiceResult = (result: Promise<any>) => {
  const previous = activeResults.get(result);
  uncancellableResults.add(result);
  if (previous && !previous.settled) previous.shared = true;
};

export const forwardServiceRequest = (source: Promise<any>, target: Promise<any>) => {
  const request = serviceResults.get(source);
  if (request) serviceResults.set(target, request);
};

export const registerServiceRace = (
  source: Promise<any>, race: Promise<any>, isReplace: () => boolean,
) => {
  const request = serviceResults.get(source);
  if (!request) return;
  serviceRaces.set(race, { request, canCancel: isReplace, scheduled: false });
};

export const serviceWasCancelled = (promise: Promise<any>) => serviceRaces.get(promise)?.request.controller.signal.aborted === true;

export const cancelSupersededService = (race: Promise<any>) => {
  const entry = serviceRaces.get(race);
  if (!entry || entry.request.settled || entry.request.shared || entry.scheduled || !entry.canCancel()) return;
  entry.scheduled = true;

  // abort 会同步执行用户的监听。等本次 race 更新队列和 loading 后再调用。
  Promise.resolve().then(() => {
    if (!entry.request.settled && !entry.request.shared) entry.request.controller.abort();
  });
};
