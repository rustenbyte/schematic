use std::fmt;
use std::num::ParseIntError;

#[derive(Debug)]
pub enum AppError {
    NotFound,
    Invalid(String),
}

impl From<ParseIntError> for AppError {
    fn from(_: ParseIntError) -> Self {
        AppError::Invalid(String::from("not a number"))
    }
}

impl From<fmt::Error> for AppError {
    fn from(_: fmt::Error) -> Self {
        AppError::Invalid(String::from("not written"))
    }
}
