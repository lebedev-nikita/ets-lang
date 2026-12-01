import { Data, Effect, Option, Result } from "effect";

export class ReservedPort extends Data.TaggedError("ReservedPort")<{ readonly port: number }> {}

declare const firstName: Option.Option<string>;
declare const lastName: Option.Option<string>;
declare const parsed: Result.Result<number, "ParseError">;

export const fullName: Option.Option<string> = gen Option {
  return `${firstName!} ${lastName!}`;
};

export const port: Result.Result<number, "ParseError" | ReservedPort> = gen Result {
  const n = parsed!;
  if (n < 1024) throw new ReservedPort({ port: n });
  return n;
};

export const program: Effect.Effect<number, "ParseError" | ReservedPort> = gen Effect {
  const n = Effect.fromResult(port)!;
  return n * 2;
}.pipe(Effect.tap(() => Effect.log("done")));
