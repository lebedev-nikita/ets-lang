import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { readTitles } from "./import.ets";
import { TodoStore, TodoStoreFile } from "./store.ets";

/** Prints a message for an expected failure and sets a failing exit code. */
const fail = effect (message: string) => {
  Console.error(message)!;
  process.exitCode = 1;
};

const todo = Command.make("todo").pipe(
  Command.withSharedFlags({
    file: Flag.String("file").pipe(
      Flag.withAlias("f"),
      Flag.withDescription("JSON file with the todos"),
      Flag.withDefault("todos.json"),
    ),
  }),
  Command.withDescription("Track todos in a JSON file"),
);

const add = Command.make(
  "add",
  { title: Argument.String("title").pipe(Argument.withSchema(Schema.NonEmptyString)) },
  effect ({ title }) => {
    const created = TodoStore!.add(title)!;
    Console.log(`Added #${created.id}: ${created.title}`)!;
  },
).pipe(Command.withDescription("Add a todo"));

const list = Command.make(
  "list",
  {},
  effect () => {
    const todos = TodoStore!.list()!;
    if (todos.length === 0) return Console.log("No todos")!;
    for (const todo of todos) {
      Console.log(`${todo.done ? "[x]" : "[ ]"} #${todo.id} ${todo.title}`)!;
    }
  },
).pipe(Command.withDescription("List todos"), Command.withAlias("ls"));

const done = Command.make(
  "done",
  { id: Argument.Int("id") },
  effect ({ id }) => {
    const completed = TodoStore!.complete(id)!;
    Console.log(`Done #${completed.id}: ${completed.title}`)!;
  },
).pipe(Command.withDescription("Mark a todo as done"));

const importTodos = Command.make(
  "import",
  { path: Argument.String("path") },
  effect ({ path }) => {
    const store = TodoStore!;
    for (const title of readTitles(path)!) {
      const created = store.add(title)!;
      Console.log(`Added #${created.id}: ${created.title}`)!;
    }
  },
).pipe(Command.withDescription("Add todos from a YAML list"));

todo.pipe(
  Command.withSubcommands([add, list, done, importTodos]),
  Command.provide(({ file }) => TodoStoreFile(file)),
  Command.run({ version: "0.0.0" }),
  Effect.catchTags({
    TodoNotFound: (error) => fail(`No todo with id ${error.id}`),
    CorruptStore: (error) => fail(`Cannot read ${error.path}: ${error.reason}`),
    InvalidImport: (error) => fail(`Cannot import ${error.path}: ${error.reason}`),
  }),
  Effect.provide(BunServices.layer),
  BunRuntime.runMain,
);
