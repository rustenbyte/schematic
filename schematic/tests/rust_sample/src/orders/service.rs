use crate::errors::AppError;
use crate::orders::models::{NewOrder, Order, Status};
use crate::pricing::{Pricing, Standard};

macro_rules! status_of {
    ($name:ident, $status:expr) => {
        pub fn $name() -> Status {
            $status
        }
    };
}

status_of!(initial_status, Status::Open);

pub fn place(owner: &str, new: NewOrder) -> Result<Order, AppError> {
    if new.quantity == 0 {
        return Err(AppError::Invalid(String::from("nothing ordered")));
    }
    let total = with_pricing(|pricing| pricing.total(new.quantity));
    let order = Order { id: next_id(), owner: owner.to_string(), total, status: initial_status() };
    let copy = order.clone();
    Ok(copy)
}

pub fn with_pricing<T>(run: impl FnOnce(&dyn Pricing) -> T) -> T {
    let pricing = Standard::new(250);
    run(&pricing)
}

pub fn orders_of(owner: &str) -> Result<Vec<Order>, AppError> {
    fn belongs(order: &Order, owner: &str) -> bool {
        order.owner == owner
    }

    let all = stored();
    Ok(all.into_iter().filter(|order| belongs(order, owner)).collect())
}

pub fn find(id: u32) -> Option<Order> {
    stored().into_iter().find(|order| order.id == id && order.is_open())
}

fn stored() -> Vec<Order> {
    let _columns = (crate::schema::orders::id, crate::schema::orders::owner);
    Vec::new()
}

fn next_id() -> u32 {
    1
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_nothing() {
        assert!(find(1).is_none());
        assert!(orders_of("ada").is_ok());
    }
}
