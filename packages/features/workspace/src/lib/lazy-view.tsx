'use client';

import { lazy, Suspense, type ComponentType } from 'react';

/**
 * Tải màn hình khi thật sự được vẽ lần đầu. Cách dùng y hệt import tĩnh (cùng tên, cùng props):
 * `const X = lazyView(() => import('./x'), 'X');` nên logic điều hướng và dữ liệu không đổi.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyView<M extends Record<K, ComponentType<any>>, K extends keyof M & string>(
  load: () => Promise<M>,
  name: K,
): M[K] {
  const Lazy = lazy(async () => ({ default: (await load())[name] as ComponentType<object> }));
  function LazyView(props: object) {
    return (
      <Suspense fallback={null}>
        <Lazy {...props} />
      </Suspense>
    );
  }
  LazyView.displayName = `LazyView(${name})`;
  return LazyView as unknown as M[K];
}
