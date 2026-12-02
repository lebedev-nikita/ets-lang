import { Effect } from "effect";

export error UserNotFound { id: number }

export interface User {
  readonly id: number;
  readonly name: string;
}

export service Users {
  find(id: number): Effect.Effect<User | undefined>;
}

export effect function getUser(id: number) {
  const users = Users!;
  const user = users.find(id)!;
  if (user === undefined) throw new UserNotFound({ id });
  return user;
}
