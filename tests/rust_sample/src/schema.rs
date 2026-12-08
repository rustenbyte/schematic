// The tables, as a macro writes them: a module for each table, and in it a type for each column.

macro_rules! table {
    ($table:ident { $($column:ident),* }) => {
        pub mod $table {
            $(
                #[allow(non_camel_case_types)]
                pub struct $column;
            )*
        }
    };
}

table!(orders { id, owner });
