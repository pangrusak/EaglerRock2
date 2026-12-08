# EaglerRock migration provenance

This repository may reuse implementation code from the user's private
`pangrusak/EaglerRock` repository. Each migrated file records its source path.
Migration is selective: code is ported with independent tests and explicit
host contracts. Third-party dependencies retain their original licenses.

## Initial migration

- `src/android/bionic-tls.mjs`: migrated from `runtime/bionic-tls.mjs`.
  Static TLS module layout, per-thread storage initialization, AArch64
  `__tls_get_addr`, and TLSDESC resolver behavior.
- `test/bionic-tls.test.mjs`: independent contract-level tests using a
  minimal fake guest host rather than importing the legacy host runtime.
