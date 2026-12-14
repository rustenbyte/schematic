//! Orders: taking them, and reading them back.

pub mod handlers;
pub mod models;
pub mod service;

use axum::routing::{get, Router};

use crate::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(handlers::list_orders).post(handlers::create_order))
        .route("/{id}", get(handlers::get_order))
}
