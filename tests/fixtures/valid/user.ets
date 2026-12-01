import { Context, Data, Effect } from "effect";

export class UserNotFound extends Data.TaggedError("UserNotFound")<{ readonly userId: number }> {}

export interface User {
  readonly id: number;
  readonly name: string;
}

export class Database extends Context.Service<
  Database,
  { findUser(id: number): Effect.Effect<User | null> }
>()("Database") {}

export effect function getUser(userId: number) {
  const db = Database!;
  const user = db.findUser(userId)!;
  if (user === null) throw new UserNotFound({ userId });
  return user;
}

export const greet = effect (userId: number) => `Hello, ${getUser(userId)!.name}`;

// The inferred type of an effect function carries all three channels.
export const check: Effect.Effect<string, UserNotFound, Database> = greet(1);
