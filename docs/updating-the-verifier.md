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

The engine's script needs rustup with Rust 1.99.1 and its `wasm32-unknown-unknown` target, and
`wasm-bindgen-cli` 0.2.129. The engine pins these versions. The header of
`scripts/build-wasm-verifier.sh` in the engine repository names them, and the commands that install
them.

## Steps

Instead of building the package, you can copy it from the engine's CI. Each CI run that builds the
package uploads it as the `wasm-verifier-first` artifact of that run, until GitHub expires the
artifact. That build gives the same bytes as the script gives on an x86_64 Linux machine. If you
copy the package, download the artifact, skip step 1, and read `<out-dir>` in step 2 as the
directory that holds the downloaded files. Use the commit of the CI run as the commit in step 3.

1. In the engine repository, at the commit you want, build the package into a new or empty
   directory:

   ```shell
   scripts/build-wasm-verifier.sh <out-dir>
   ```

   `<out-dir>` is the directory that receives the package. The script prints the gzipped size of the
   module and its glue, then `SHA256SUMS`. A release build over 1.5 MB gzipped then fails, and
   names the limit. Copy the package only when the script exits without an error.
2. Copy four files from `<out-dir>` over the old ones in this repository's `public/engine-verify/`.
   They are `engine_verify_bg.wasm`, `engine_verify.js`, `engine_verify.d.ts` and `SHA256SUMS`.
3. In `src/lib/engine/wasm-pin.json`, set `engineCommit` to the engine commit that you built. Set
   `sha256` to the hash of `engine_verify_bg.wasm`, and `glueSha256` to the hash of
   `engine_verify.js`. `SHA256SUMS` lists both hashes.
4. Run `npm run build`. Before it builds, the command checks `engine_verify_bg.wasm` and
   `engine_verify.js` against `wasm-pin.json`. When a hash does not match, the check prints the
   file's hash and the pinned hash, and the build stops. When both hashes match, the build runs to
   the end without an error.
