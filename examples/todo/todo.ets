import { Data, Schema } from "effect";

export class Todo extends Schema.Class<Todo>("todo/Todo")({
  id: Schema.Int,
  title: Schema.NonEmptyString,
  done: Schema.Boolean,
}) {}

export const TodoList = Schema.Array(Todo);

export class TodoNotFound extends Data.TaggedError("TodoNotFound")<{ readonly id: number }> {}

export class CorruptStore extends Data.TaggedError("CorruptStore")<{
  readonly path: string;
  readonly reason: string;
}> {}
