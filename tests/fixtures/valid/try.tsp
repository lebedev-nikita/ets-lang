import { Cause, Effect } from "effect";

error Invalid { reason: string }

const half = (n: number): number => {
  if (n % 2 !== 0) throw new RangeError(`${n} is odd`);
  return n / 2;
};

// `try x` is an effect; nothing runs until it is unwrapped.
export const lazy: Effect.Effect<number, Cause.UnknownError> = try half(2);

// `try x!` runs it and propagates the error.
effect function runs(n: number) {
  return try half(n)!;
}
export const run: Effect.Effect<number, Cause.UnknownError> = runs(2);

// Promises are awaited.
effect function awaits() {
  return try Promise.resolve("done")!;
}
export const awaited: Effect.Effect<string, Cause.UnknownError> = awaits();

// `catch` after `!` maps the failure.
effect function mapped(n: number) {
  return try half(n)! catch (e) {
    throw new Invalid({ reason: String(e.cause) });
  };
}
export const remapped: Effect.Effect<number, Invalid> = mapped(3);

// Lazy effects compose, for example to run concurrently.
effect function both() {
  return Effect.all([try half(2), try Promise.resolve(1)], { concurrency: 2 })!;
}
export const concurrent: Effect.Effect<[number, number], Cause.UnknownError> = both();
