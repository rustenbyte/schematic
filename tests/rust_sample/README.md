# The Rust sample

A crate the tests read a Rust scan from. It depends on nothing outside this folder: `stubs/` holds stand-ins for
`axum`, `axum-core` and `serde_derive`, with the names the sample uses where those crates have them.

`index.scip` is what `rust-analyzer scip` made of it, so that the tests need no Rust toolchain. It was made with
rust-analyzer 1.94.1, with tests left out (`cfg.setTest` false), from a copy of this folder in a temporary
directory; that directory's path is the only one the index holds.

After a change to the sample, make the index again: scan a copy of this folder with `schematic scan`, and copy
`work/index.scip` from the results folder it names over the one here. With a toolchain on the PATH,
`test_the_recorded_index_is_what_the_analyser_makes` then checks the two against each other.
