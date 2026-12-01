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
