use serde_derive::Serialize;

/// An order as it is stored and sent.
#[derive(Clone, Serialize)]
pub struct Order {
    pub id: u32,
    pub owner: String,
    pub total: u32,
    pub status: Status,
}

impl Order {
    pub fn is_open(&self) -> bool {
        matches!(self.status, Status::Open)
    }
}

#[derive(Clone)]
pub struct NewOrder {
    pub item: String,
    pub quantity: u32,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Status {
    Open,
    Shipped,
}
