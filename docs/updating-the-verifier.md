<!-- prose-check -->
# Updating the verifier

The console checks each trading server's attestation and signed answers in the engine's own
verifier, compiled to WebAssembly. This page describes how to replace that verifier with a newer
build from the engine repository.

`public/engine-verify/` holds the package that the engine's `scripts/build-wasm-verifier.sh`
writes: `engine_verify_bg.wasm`, its JavaScript glue and types, and `SHA256SUMS`. The package is
copied in unchanged. `src/lib/engine/wasm-pin.json` records the engine commit it was built from,
and the hashes of the `.wasm` file and its glue.

To update the verifier, build the package in the engine repository on x86_64 Linux. That is the one
host on which the engine's build gives the same bytes. Copy the files over the old ones, and update
`wasm-pin.json` with the new commit and hashes.
