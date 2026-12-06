import { Fragment, useCallback, useSyncExternalStore } from 'react';
import type React from 'react';
import { getLanguage, subscribeLanguage, translateIn } from './store';
import type { Language, ParamValue, TArgs, TFunction, TKey, TParams } from './types';

/** Current language; re-renders the component when it changes. */
export function useLanguage(): Language {
  return useSyncExternalStore(subscribeLanguage, getLanguage, getLanguage);
}

/**
 * `const t = useT(); t('common.save'); t('common.days', { count: 3 })` — keys and placeholders are type-checked
 * against the English dictionary. Works without a provider (English until another language is chosen).
 */
export function useT(): TFunction {
  const language = useLanguage();
  return useCallback(
    <K extends TKey>(key: K, ...args: TArgs<K>) => translateIn(language, key, args[0] as Record<string, ParamValue> | undefined),
    [language],
  ) as TFunction;
}

/**
 * Message with React elements in its placeholders, e.g. en "Tap {button} to continue" with
 * `<T k="update.steps.tap" values={{ button: <strong>Update</strong> }} />`. Plain values work too.
 */
export function T<K extends TKey>({ k, values }: { k: K; values: Record<TParams<K>, React.ReactNode> }) {
  const language = useLanguage();
  const marker = '\u0000';
  const nodes: React.ReactNode[] = [];
  const names: string[] = [];
  const params: Record<string, ParamValue> = {};
  for (const [name, value] of Object.entries(values as Record<string, React.ReactNode>)) {
    if (typeof value === 'string' || typeof value === 'number') params[name] = value;
    else {
      params[name] = `${marker}${names.length}${marker}`;
      names.push(name);
      nodes.push(value);
    }
  }
  const text = translateIn(language, k, params);
  const parts = text.split(marker);
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? <Fragment key={index}>{nodes[Number(part)]}</Fragment> : part ? <Fragment key={index}>{part}</Fragment> : null,
      )}
    </>
  );
}
