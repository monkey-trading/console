<!-- prose-check -->
# Updating the verifier

The console checks each trading server's attestation and signed answers in the engine's own
verifier, compiled to WebAssembly. This page describes how to replace that verifier with a newer
build from the engine repository.

`public/engine-verify/` holds four files of the package that the engine's
`scripts/build-wasm-verifier.sh` writes. They are `engine_verify_bg.wasm`, its JavaScript glue
`engine_verify.js`, its types `engine_verify.d.ts`, and `SHA256SUMS`. Each file is copied in
unchanged. `src/lib/engine/wasm-pin.json` records the engine commit that the package was built from,
and the SHA-256 hashes of the `.wasm` file and its glue.

## Before you start

You need a checkout of the [engine repository](https://github.com/monkey-trading/engine) on an
x86_64 Linux machine. That is the one kind of host on which the engine's build of a commit gives the
same bytes on every machine.

The engine's script needs the engine's pinned Rust toolchain with its `wasm32-unknown-unknown`
target, and `wasm-bindgen-cli` at its pinned version. The header of `scripts/build-wasm-verifier.sh`
in the engine repository names both versions and the commands that install them.

## Steps

1. In the engine repository, at the commit you want, build the package into a new or empty
   directory:

   ```shell
   scripts/build-wasm-verifier.sh <out-dir>
   ```

   `<out-dir>` is the directory that receives the package. The script prints the package's size and
   its `SHA256SUMS`.
2. Copy four files from `<out-dir>` over the old ones in this repository's `public/engine-verify/`.
   They are `engine_verify_bg.wasm`, `engine_verify.js`, `engine_verify.d.ts` and `SHA256SUMS`.
3. In `src/lib/engine/wasm-pin.json`, set `engineCommit` to the engine commit that you built. Set
   `sha256` to the hash of `engine_verify_bg.wasm`, and `glueSha256` to the hash of
   `engine_verify.js`. `SHA256SUMS` lists both hashes.
4. Run `npm run build`. Before it builds, the command checks both files against `wasm-pin.json`.
   When a hash does not match, the check prints the file's hash and the pinned hash, and the build
   stops.
