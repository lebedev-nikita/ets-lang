import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API } from "typescript/async";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { createFormatter } from "../src/format.ts";

const api = new API();
const formatWith = createFormatter(api);
/** Formats with the `effect` feature, which these tests cover. */
const format = (source: string, options = {}) => formatWith(source, new Set(["effect"]), options);
afterAll(() => api.close());

/** Formats lines of source and returns the lines of the result. */
const formatLines = async (lines: readonly string[], options = {}) => {
  const result = await format(`${lines.join("\n")}\n`, options);
  expect(result.errors).toEqual([]);
  return result.code.trimEnd().split("\n");
};

describe("formatter", () => {
  test("formats effect functions, methods and arrow functions", async () => {
    expect(
      await formatLines([
        "export   effect function   getUser(id:number){return id}",
        "const anonymous = effect function(){ return 1 }",
        'effect("span")   function traced() {}',
        "const o = { effect add(title:string){ return title } }",
        "const f = effect (x:number)=>x!",
        "const g = effect x=>x!",
        "const h = effect ()=>{ return 1 }",
      ]),
    ).toEqual([
      "export effect function getUser(id: number) {",
      "  return id;",
      "}",
      "const anonymous = effect function () {",
      "  return 1;",
      "};",
      'effect("span") function traced() {}',
      "const o = {",
      "  effect add(title: string) {",
      "    return title;",
      "  },",
      "};",
      "const f = effect (x: number) => x!;",
      "const g = effect (x) => x!;",
      "const h = effect () => {",
      "  return 1;",
      "};",
    ]);
  });

  test("formats blocks like arrow functions", async () => {
    expect(
      await formatLines([
        "const a = effect { return 1 }",
        "const b = gen(Option) { return Option.some(1)! }",
        "const c = effect { return 1 }.pipe(Effect.orDie)",
        "run(effect { return 1 })",
      ]),
    ).toEqual([
      "const a = effect {",
      "  return 1;",
      "};",
      "const b = gen(Option) {",
      "  return Option.some(1)!;",
      "};",
      "const c = effect {",
      "  return 1;",
      "}.pipe(Effect.orDie);",
      "run(effect {",
      "  return 1;",
      "});",
    ]);
  });

  test("formats declarations and layers", async () => {
    expect(
      await formatLines([
        "export error NotFound {id:number}",
        'service("my/Users") Users {',
        "  find(id:number):Effect.Effect<User>",
        "  all(): Effect.Effect<User[]> }",
        "export layer(Users)   UsersLive { return { find: (id) => Effect.succeed(id) } }",
        "layer(Users) UsersFile(path:string) { return make(path) }",
      ]),
    ).toEqual([
      "export error NotFound { id: number }",
      'service("my/Users") Users {',
      "  find(id: number): Effect.Effect<User>;",
      "  all(): Effect.Effect<User[]>;",
      "}",
      "export layer(Users) UsersLive {",
      "  return { find: (id) => Effect.succeed(id) };",
      "}",
      "layer(Users) UsersFile(path: string) {",
      "  return make(path);",
      "}",
    ]);
  });

  test("formats catch clauses and try", async () => {
    expect(
      await formatLines([
        "effect function f() {",
        "  const a = find(1)! catch (e:NotFound) { return 0 } catch { return 1 }",
        "  const b = try parse(text)! catch(e) { throw new Invalid({cause:e}) }",
        "  const c = try   load()",
        "  void ignored()",
        "  return [a, b, c]",
        "}",
      ]),
    ).toEqual([
      "effect function f() {",
      "  const a = find(1)! catch (e: NotFound) {",
      "    return 0;",
      "  } catch {",
      "    return 1;",
      "  };",
      "  const b = try parse(text)! catch (e) {",
      "    throw new Invalid({ cause: e });",
      "  };",
      "  const c = try load();",
      "  void ignored();",
      "  return [a, b, c];",
      "}",
    ]);
  });

  test("formats defer", async () => {
    const result = await formatWith(
      "function f(){\n  defer   console.log('world')\n  defer {log()}\n  defer(1)\n}\n",
      new Set(["defer"]),
    );
    expect(result).toEqual({
      code: 'function f() {\n  defer console.log("world");\n  defer {\n    log();\n  }\n  defer(1);\n}\n',
      errors: [],
    });
  });

  test("leaves identifiers with the names of keywords alone", async () => {
    expect(
      await formatLines([
        "const effect = 1; effect(2); const error = new Error('x')",
        "const layer = Layer.merge(a, b); promise.catch(f)",
      ]),
    ).toEqual([
      "const effect = 1;",
      "effect(2);",
      'const error = new Error("x");',
      "const layer = Layer.merge(a, b);",
      "promise.catch(f);",
    ]);
  });

  test("applies oxfmt options", async () => {
    expect(
      await formatLines(["error NotFound { id: number }", "effect function f() { return 'a' }"], {
        semi: false,
        singleQuote: true,
      }),
    ).toEqual(["error NotFound { id: number }", "effect function f() {", "  return 'a'", "}"]);
  });

  test("wraps lines at the width of the TS Plus syntax", async () => {
    const line = `layer(TodoStore) TodoStoreFile(path: string, options: Options, logger: Logger) {}`;
    expect(await formatLines([line], { printWidth: line.length })).toEqual([line]);
    expect(await formatLines([line], { printWidth: line.length - 1 })).toEqual([
      "layer(TodoStore) TodoStoreFile(",
      "  path: string,",
      "  options: Options,",
      "  logger: Logger,",
      ") {}",
    ]);
  });

  test("keeps the source of the repository formatted and formatting idempotent", async () => {
    const files = [
      "examples/hello/main.tsp",
      "examples/hello/users.tsp",
      "examples/todo/main.tsp",
      "examples/todo/store.tsp",
      "tests/fixtures/valid/catch.tsp",
      "tests/fixtures/invalid/errors.tsp",
      "tests/fixtures/defer/main.tsp",
    ];
    for (const file of files) {
      const source = readFileSync(join(import.meta.dirname, "..", file), "utf8");
      expect((await formatWith(source, new Set(["effect", "defer"]))).code, file).toBe(source);
    }
  });

  test("returns the source unchanged when it does not parse", async () => {
    const source = "effect function f( {\n";
    const result = await format(source);
    expect(result.code).toBe(source);
    expect(result.errors).not.toEqual([]);
  });

  test("tsplus-fmt formats standard input for editors", () => {
    const root = join(import.meta.dirname, "..");
    const result = spawnSync(
      process.execPath,
      ["src/+fmt.ts", "--stdin-filepath", "examples/todo/new.tsp"],
      { cwd: root, input: "effect function f(){return 1}", encoding: "utf8" },
    );
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe("effect function f() {\n  return 1;\n}\n");
  });
});
