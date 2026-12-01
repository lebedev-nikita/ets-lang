import { Effect, FileSystem, PlatformError, Schema } from "effect";
import { CorruptStore, Todo, TodoList, TodoNotFound } from "./todo.ets";

export type StoreError = CorruptStore | PlatformError.PlatformError;

/** Todos persisted between runs. */
export service TodoStore {
  list(): Effect.Effect<ReadonlyArray<Todo>, StoreError>;
  add(title: string): Effect.Effect<Todo, StoreError>;
  complete(id: number): Effect.Effect<Todo, StoreError | TodoNotFound>;
}

/** Stores todos as JSON in the file at `path`. */
export layer(TodoStore) TodoStoreFile(path: string) {
  const fs = FileSystem.FileSystem!;
  const json = Schema.fromJsonString(TodoList, { space: 2 });

  const load = effect () => {
    if (!fs.exists(path)!) return [];
    const text = fs.readFileString(path)!;
    return Schema.decodeEffect(json)(text)! catch (e: Schema.SchemaError) {
      throw new CorruptStore({ path, reason: e.message });
    };
  };

  const save = effect (todos: ReadonlyArray<Todo>) => {
    const text = Schema.encodeEffect(json)(todos).pipe(Effect.orDie)!;
    fs.writeFileString(path, `${text}\n`)!;
  };

  return {
    list: load,

    effect add(title) {
      const todos = load()!;
      const id = Math.max(0, ...todos.map((todo) => todo.id)) + 1;
      const todo = new Todo({ id, title, done: false });
      save([...todos, todo])!;
      return todo;
    },

    effect complete(id) {
      const todos = load()!;
      const todo = todos.find((todo) => todo.id === id);
      if (todo === undefined) throw new TodoNotFound({ id });
      const done = new Todo({ ...todo, done: true });
      save(todos.map((other) => (other.id === id ? done : other)))!;
      return done;
    },
  };
}
