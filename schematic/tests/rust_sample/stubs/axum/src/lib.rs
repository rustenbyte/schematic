//! A stand-in for axum with the names the sample uses, where axum has them, and no behaviour.

pub mod extract {
    pub use axum_core::extract::FromRequestParts;
}

pub mod routing {
    use std::marker::PhantomData;

    pub use self::method_routing::{get, post, MethodRouter};

    pub struct Router<S> {
        state: PhantomData<S>,
    }

    impl<S> Router<S> {
        pub fn new() -> Self {
            Router { state: PhantomData }
        }

        pub fn route(self, _path: &str, _method_router: MethodRouter) -> Self {
            self
        }

        pub fn nest(self, _path: &str, _router: Router<S>) -> Self {
            self
        }

        pub fn merge(self, _other: Router<S>) -> Self {
            self
        }

        pub fn with_state(self, _state: S) -> Self {
            self
        }
    }

    pub mod method_routing {
        pub struct MethodRouter;

        impl MethodRouter {
            pub fn get<H>(self, _handler: H) -> Self {
                self
            }

            pub fn post<H>(self, _handler: H) -> Self {
                self
            }
        }

        pub fn get<H>(_handler: H) -> MethodRouter {
            MethodRouter
        }

        pub fn post<H>(_handler: H) -> MethodRouter {
            MethodRouter
        }
    }
}
