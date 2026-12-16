import { fallback, optional, type GenericSchema } from 'valibot';

/** An output type without the index signature `looseObject` adds: the fields the schema lists, as an interface would say them. */
export type Listed<T> = T extends unknown
  ? { [K in keyof T as string extends K ? never : number extends K ? never : K]: T[K] }
  : never;

/** Like `lenient`, but null reads as absent too, for a field whose type never allowed null. */
export const absent = <S extends GenericSchema>(schema: S) => optional(fallback(schema, undefined));
