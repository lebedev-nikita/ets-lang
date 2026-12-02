set dotenv-load

# Install dependencies.
install:
    vp install

# Format, lint and type-check the sources and the examples, check formatting of .tsp files, and test the grammar.
check: install grammar-test
    vp check
    node src/+fmt.ts --check
    vp exec tsc --runExternalCode -p examples/hello/tsconfig.json
    vp exec tsc --runExternalCode -p examples/todo/tsconfig.json

# Format and fix lint issues.
fix: install
    vp check --fix
    node src/+fmt.ts

# Run the tests.
test: install
    vp test

# Type-check a project with .tsp files, e.g. `just tsc -p path/to/tsconfig.json`.
tsc *args: install
    vp exec tsc --runExternalCode {{ args }}

# Run an .tsp file with Bun, e.g. `just run examples/hello/main.tsp`.
run file *args: install
    bun --preload ./src/+bunPreload.ts {{ file }} {{ args }}

# Install the dependencies of the editor packages.
editors-install:
    cd editors/tree-sitter-tsplus && bun install
    cd editors/vscode && bun install

# Generate the tree-sitter parser after changing editors/tree-sitter-tsplus/grammar.js.
grammar: editors-install
    cd editors/tree-sitter-tsplus && ./node_modules/.bin/tree-sitter generate

# Run the tree-sitter grammar tests.
grammar-test: editors-install
    cd editors/tree-sitter-tsplus && ./node_modules/.bin/tree-sitter test

# Build the Zed extension.
zed:
    rustup target add wasm32-wasip2
    cd editors/zed && cargo build --release --target wasm32-wasip2

# Build the VS Code extension into editors/vscode/dist.
vscode: editors-install
    cd editors/vscode && bun build src/extension.ts --target node --format cjs --external vscode --outfile dist/extension.cjs
    cd editors/vscode && ./node_modules/.bin/vsce package --no-dependencies --skip-license --out dist/tsplus.vsix
