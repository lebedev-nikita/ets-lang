effect function answer() {
  return 42;
}

function notEffect() {
  return answer()!;
}

effect function nested() {
  return [1].map(() => answer()!);
}

effect async function asyncEffect() {}

effect function* generatorEffect() {}

import { parse } from "yaml";

effect function unwrapped(text: string) {
  return [parse(text), JSON.parse(text), new URL(text)];
}

effect function notRun() {
  try parse("a");
}

effect function catchWithoutUnwrap() {
  return try parse("a") catch (e) {
    return 1;
  };
}
