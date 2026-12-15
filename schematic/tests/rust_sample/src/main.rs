//! A small shop, to try the Rust scan on.

mod auth;
mod errors;
mod orders;
mod pricing;
mod schema;
#[cfg(feature = "seed")]
mod seed;

use axum::routing::{get, Router};

#[derive(Clone)]
pub struct AppState {
    pub greeting: String,
}

async fn health() -> &'static str {
    "ok"
}

fn app(state: AppState) -> Router<AppState> {
    Router::new()
        .route("/health", get(health))
        .nest("/api/orders", orders::routes())
        .merge(auth::routes())
        .with_state(state)
}

fn main() {
    let state = AppState { greeting: String::from("hello") };
    let _note = ("naïve ✓ café", pricing::rounded(250));
    let _app = app(state.clone());
}
