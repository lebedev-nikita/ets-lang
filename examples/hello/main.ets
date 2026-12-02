import { Effect, Layer } from "effect";
import { getUser, Users } from "./users.ets";

const UsersLive = Layer.succeed(Users)({
  find: (id) => Effect.succeed(id === 1 ? { id, name: "Ada" } : undefined),
});

effect function greet(id: number) {
  const user = getUser(id)!;
  return `Hello, ${user.name}!`;
}

const program = effect {
  console.log(greet(1)!);
  const missing = Effect.result(greet(2))!;
  console.log(
    missing._tag === "Failure" ? `Failed with ${missing.failure._tag}` : "Unexpected success",
  );
}.pipe(Effect.provide(UsersLive));

Effect.runPromise(program);
