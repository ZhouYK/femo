import { act, renderHook } from '@testing-library/react-hooks';
import glue from '../../src/core/glue';
import { callbackToModelsMap, modelToCallbacksMap } from '../../src/core/unsubscribe';
import useDerivedStateWithModel from '../../src/hooks/rareHooks/useDerivedStateWithModel';
import useDerivedState from '../../src/hooks/useDerivedState';

// https://github.com/ZhouYK/femo/issues/67
describe('subscription leak test', () => {
  test('useDerivedState', () => {
    const before = callbackToModelsMap.size;
    const { unmount } = renderHook(() => useDerivedState(0, () => 1, [1]));
    expect(callbackToModelsMap.size).toBeGreaterThan(before);

    unmount();
    expect(callbackToModelsMap.size).toBe(before);
  });

  test('useDerivedStateWithModel', () => {
    const model = glue(0);
    const { result, unmount } = renderHook(() => useDerivedStateWithModel(model, (s) => s, [1]));
    act(() => {
      model(5);
    });
    expect(result.current[0]).toBe(5);

    unmount();
    expect(modelToCallbacksMap.has(model)).toBe(false);
  });
});
