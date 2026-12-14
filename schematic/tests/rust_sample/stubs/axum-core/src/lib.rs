//! A stand-in for axum-core: the trait an extractor implements.

pub mod extract {
    pub trait FromRequestParts<S>: Sized {
        type Rejection;

        fn from_request_parts(state: &S) -> Result<Self, Self::Rejection>;
    }
}
