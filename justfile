set dotenv-load

# Install dependencies.
install:
    vp install

# Format, lint and type-check the sources and the example.
check: install
    vp check
    vp exec tsc --runExternalCode -p examples/hello/tsconfig.json
    vp exec tsc --runExternalCode -p examples/todo/tsconfig.json

# Format and fix lint issues.
fix: install
    vp check --fix

# Run the tests.
test: install
    vp test

# Type-check a project with .ets files, e.g. `just tsc -p path/to/tsconfig.json`.
tsc *args: install
    vp exec tsc --runExternalCode {{ args }}

# Run an .ets file with Bun, e.g. `just run examples/hello/main.ets`.
run file *args: install
    bun --preload ./src/+bunPreload.ts {{ file }} {{ args }}
