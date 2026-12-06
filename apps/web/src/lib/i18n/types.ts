import type { en } from './locales/en';

/** Languages the app ships. English is the default and the fallback for any missing message. */
export type Language = 'en' | 'hi' | 'mr';

/** A message with plural forms, chosen with Intl.PluralRules by the `count` parameter. */
export interface PluralMessage {
  readonly one?: string;
  readonly other: string;
}

/** Same shape as the English dictionary, with every message widened to `string`: what hi/mr must provide. */
type Widen<T> = T extends string ? string : { readonly [K in keyof T]: Widen<T[K]> };
export type Dictionary = Widen<typeof en>;

type Paths<T, P extends string = ''> = {
  [K in keyof T & string]: T[K] extends string
    ? `${P}${K}`
    : T[K] extends { readonly other: string }
      ? `${P}${K}`
      : Paths<T[K], `${P}${K}.`>;
}[keyof T & string];

/** Every message key, e.g. 'common.save' or 'shell.member.tabs.home'. */
export type TKey = Paths<typeof en>;

type At<T, K extends string> = K extends `${infer H}.${infer R}`
  ? H extends keyof T ? At<T[H], R> : never
  : K extends keyof T ? T[K] : never;

type Placeholders<S> = S extends `${string}{${infer P}}${infer R}` ? P | Placeholders<R> : never;

type MessageParams<M> = M extends string
  ? Placeholders<M>
  : M extends { readonly other: infer O }
    ? 'count' | Placeholders<O> | (M extends { readonly one: infer X } ? Placeholders<X> : never)
    : never;

/** Placeholder names of a message (`{name}` in the English text; `count` for plurals). */
export type TParams<K extends TKey> = MessageParams<At<typeof en, K>>;

export type ParamValue = string | number;

/** Arguments after the key: none for a plain message, an object with every placeholder otherwise. */
export type TArgs<K extends TKey> = [TParams<K>] extends [never]
  ? [params?: undefined]
  : [params: Record<TParams<K>, ParamValue>];

export type TFunction = <K extends TKey>(key: K, ...args: TArgs<K>) => string;
