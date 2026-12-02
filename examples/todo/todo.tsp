import { Schema } from "effect";

export class Todo extends Schema.Class<Todo>("todo/Todo")({
  id: Schema.Int,
  title: Schema.NonEmptyString,
  done: Schema.Boolean,
}) {}

export const TodoList = Schema.Array(Todo);

export error TodoNotFound { id: number }

export error CorruptStore { path: string; reason: string }
