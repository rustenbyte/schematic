use axum::extract::FromRequestParts;
use axum::routing::{post, Router};

use crate::errors::AppError;
use crate::AppState;

/// Who asks: read from the request before a handler runs.
pub struct AuthUser {
    pub name: String,
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = AppError;

    fn from_request_parts(state: &AppState) -> Result<Self, AppError> {
        Ok(AuthUser { name: state.greeting.clone() })
    }
}

pub async fn login() -> &'static str {
    "in"
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/login", post(login))
}
