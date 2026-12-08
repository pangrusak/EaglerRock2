# EaglerRock 2

A clean-room, test-first AArch64 Android runtime targeting WebAssembly in the browser.

## Status

Implemented: bounded ELF64 little-endian header and program-header parsing, including AArch64 validation and PT_LOAD checks.

Not implemented: dynamic linking, relocations, symbol lookup, guest execution, Bionic, JNI, Android APIs, graphics, audio, and networking. No game startup capability is claimed.

## Development

Requires Node.js 22 or newer. Run `npm test`.

## Rules

- Reject malformed or unsupported inputs explicitly.
- Never treat a skipped initializer or unresolved symbol as success.
- Keep parsing, loading, linking, execution, and platform compatibility separate.
- Every milestone needs executable fixtures and negative tests.
- Preserve source provenance and licensing when adapting existing work.
