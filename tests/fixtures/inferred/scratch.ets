// A file outside any tsconfig: it belongs to an inferred project.
effect function find(id: number) {
  return id;
}

export const value = find(1);
