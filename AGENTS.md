# Agent notes

TS Plus translates `.tsp` files to TypeScript. Language design decisions live in [`docs/decisions.md`](docs/decisions.md); check proposed syntax against them. Open work, the discussion queue and the backlog are in [`docs/roadmap.md`](docs/roadmap.md).

- TS Plus is TypeScript with optional syntax features that a project enables in the options of its `contentMappers` entry; `src/features.ts` lists them. Without enabled features, `.tsp` is plain TypeScript. Features must stay independent and must not claim the same syntax; TypeScript syntax that a feature takes over is reserved in every `.tsp` file (`ReservedSyntax` in `src/transform.ts`).
- The package is a TypeScript 7.1 content mapper: `src/+contentMapper.ts` is the process that TypeScript starts, `src/transform.ts` is the translator, and `src/translate.ts` applies the rules of the enabled features over one parse tree.
- The translator must stay syntactic: no type checker access. Where meaning depends on types, generate calls whose overloads let TypeScript infer the result.
- Parse with the asynchronous TypeScript API (`typescript/async`): the synchronous one does not work under Bun. `src/compile.ts` and the Bun and Vite plugins build on the translator for running `.tsp` files.
- `src/+lsp.ts` is `tsplus-lsp`: it runs the TypeScript language server and registers the content mapper for `.tsp` files outside any tsconfig.
- `src/format.ts` formats `.tsp` with oxfmt by encoding TS Plus constructs as TypeScript and decoding them after formatting; `src/+fmt.ts` is the `tsplus-fmt` command.
- The translator must not add or remove line breaks before the end of the file, so that stack traces keep `.tsp` line numbers.
- In the TypeScript 7.1 AST, some `SyntaxKind` members differ from TypeScript 6, for example `EndOfFile` instead of `EndOfFileToken`.
- Commands are in the `justfile`.

# Learning more about Effect

This repository uses the Effect Typescript library.

Before writing any Effect code, first read `node_modules/effect/AGENTS.md`
**completely**, and follow the links in the file when required.

If you need to learn more about particular Effect apis and concepts that the
guide doesn't cover, search through the source code in `node_modules/effect/src`.
