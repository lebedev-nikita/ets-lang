// `defer` in ordinary and effect functions; run by tests/run.test.ts.
import { Effect, Fiber } from "effect";

function greet() {
  defer console.log("world");
  defer {
    console.log("hello");
  }
  console.log("body");
}
greet();

for (const name of ["a", "b"]) {
  defer console.log(`close ${name}`);
  console.log(`open ${name}`);
}

async function load() {
  defer await Promise.resolve().then(() => console.log("async cleanup"));
  console.log("load");
}

effect function failing() {
  defer Effect.log("cleanup after failure")!;
  return Effect.fail("boom")!;
}

effect function nested(n: number) {
  if (n > 0) {
    defer console.log("inner cleanup");
    if (n > 5) return "early";
  }
  return "late";
}

effect function interrupted() {
  defer console.log("cleanup after interruption");
  Effect.never!;
}

const main = effect {
  try load()!;
  console.log(String(Effect.exit(failing())!));
  const early: string = nested(10)!;
  console.log(early, nested(1)!);
  const fiber = Effect.forkChild(interrupted())!;
  Effect.sleep("5 millis")!;
  Fiber.interrupt(fiber)!;
};
Effect.runPromise(main);
