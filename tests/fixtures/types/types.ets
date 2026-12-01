import { Option } from "effect";

effect function answer() {
  return 42;
}

effect function wrongType() {
  const n: string = answer()!;
  return n;
}

effect function notYieldable() {
  42!;
}

const noFail = gen(Option) {
  throw new Error();
};

const noGen = gen(Math) {
  return 1;
};

error Missing { id: number }
const badField = new Missing({ id: "1" });
