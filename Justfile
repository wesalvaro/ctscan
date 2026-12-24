set shell := ["bash", "-euo", "pipefail", "-c"]

default: build

# Install JS dependencies
install:
    npm install

# Type-check TypeScript sources
typecheck:
    if command -v tsc >/dev/null 2>&1; then tsc --noEmit; else npx tsc --noEmit; fi

# Build standalone offline single-file static website (dist/index.html)
build:
    node scripts/build.mjs

# Watch source files and rebuild dist/index.html on change
watch:
    node scripts/build.mjs --watch

# Run typecheck and build
check: typecheck build

# Open the standalone offline HTML directly in the default browser (file://, no server!)
open: build
    open dist/ct-volume-viewer.html

# Clean generated build artifacts
clean:
    rm -rf dist
