/// What an order costs.
pub trait Pricing {
    fn total(&self, quantity: u32) -> u32;
}

pub struct Standard {
    unit: u32,
}

impl Standard {
    pub fn new(unit: u32) -> Self {
        Standard { unit }
    }

    fn unit(&self) -> u32 {
        self.unit
    }
}

impl Pricing for Standard {
    fn total(&self, quantity: u32) -> u32 {
        rounded(self.unit() * quantity)
    }
}

pub fn rounded(amount: u32) -> u32 {
    amount / 10 * 10
}
