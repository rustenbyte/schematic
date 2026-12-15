//! Only built with the `seed` feature, which is off: no part of the scan.

pub fn seed() -> u32 {
    crate::pricing::rounded(1)
}
