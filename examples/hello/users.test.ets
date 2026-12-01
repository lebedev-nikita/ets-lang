import { Effect, Layer } from "effect";
import { expect, test } from "vite-plus/test";
import { getUser, Users } from "./users.ets";

const UsersTest = Layer.succeed(Users)({
  find: (id) => Effect.succeed(id === 7 ? { id, name: "Grace" } : undefined),
});

const run = <A, E>(effect: Effect.Effect<A, E, Users>) =>
  Effect.runPromise(effect.pipe(Effect.provide(UsersTest)));

test("finds a user", async () => {
  expect(await run(getUser(7))).toEqual({ id: 7, name: "Grace" });
});

test("fails with UserNotFound for a missing user", async () => {
  const error = await run(
    gen Effect {
      const result = Effect.result(getUser(1))!;
      return result._tag === "Failure" ? result.failure._tag : "no error";
    },
  );
  expect(error).toBe("UserNotFound");
});
