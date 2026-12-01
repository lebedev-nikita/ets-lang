import { Context, Data, Effect } from "effect";

export class UserNotFound extends Data.TaggedError("UserNotFound")<{ readonly id: number }> {}

export interface User {
  readonly id: number;
  readonly name: string;
}

export class Users extends Context.Service<
  Users,
  { find(id: number): Effect.Effect<User | undefined> }
>()("hello/Users") {}

export effect function getUser(id: number) {
  const users = Users!;
  const user = users.find(id)!;
  if (user === undefined) throw new UserNotFound({ id });
  return user;
}
