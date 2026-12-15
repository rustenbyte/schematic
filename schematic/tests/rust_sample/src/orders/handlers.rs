use crate::auth::AuthUser;
use crate::errors::AppError;
use crate::orders::models::{NewOrder, Order};
use crate::orders::service;

pub async fn list_orders(user: AuthUser) -> Result<Vec<Order>, AppError> {
    service::orders_of(&user.name)
}

pub async fn create_order(user: AuthUser, new: NewOrder) -> Result<Order, AppError> {
    let order = service::place(&user.name, new)?;
    Ok(order)
}

pub async fn get_order(id: u32) -> Result<Order, AppError> {
    service::find(id).ok_or(AppError::NotFound)
}
