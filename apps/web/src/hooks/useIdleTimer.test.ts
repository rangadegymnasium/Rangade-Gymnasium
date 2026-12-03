import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useIdleTimer } from '@/hooks/useIdleTimer';

describe('useIdleTimer', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('warns before timeout, then fires onIdle once', () => {
    const onIdle = vi.fn();
    const { result } = renderHook(() => useIdleTimer({ timeoutMs: 10_000, warningMs: 3_000, onIdle }));
    act(() => { vi.advanceTimersByTime(6_000); });
    expect(result.current.warning).toBe(false);
    act(() => { vi.advanceTimersByTime(2_000); });
    expect(result.current.warning).toBe(true);
    act(() => { vi.advanceTimersByTime(3_000); });
    expect(onIdle).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(5_000); });
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('activity resets the timer before the warning phase', () => {
    const onIdle = vi.fn();
    renderHook(() => useIdleTimer({ timeoutMs: 10_000, warningMs: 3_000, onIdle }));
    act(() => { vi.advanceTimersByTime(5_000); });
    act(() => { window.dispatchEvent(new Event('pointerdown')); });
    act(() => { vi.advanceTimersByTime(8_000); });
    expect(onIdle).not.toHaveBeenCalled();
  });
});
