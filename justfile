set dotenv-load

# Install dependencies.
install:
    vp install

# Format, lint and type-check the project sources.
check: install
    vp check

# Format and fix lint issues.
fix: install
    vp check --fix

# Run the tests.
test: install
    vp test

# Type-check a project with .ets files, e.g. `just tsc -p path/to/tsconfig.json`.
tsc *args: install
    vp exec tsc --runExternalCode {{ args }}
