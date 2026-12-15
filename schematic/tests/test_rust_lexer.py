from schematic.rust.lexer import TokenKind, Tokens


def texts(source: str) -> list[str]:
    tokens = Tokens(source.encode())
    return [tokens[number].text for number in range(len(tokens))]


def kinds(source: str) -> list[TokenKind]:
    tokens = Tokens(source.encode())
    return [tokens[number].kind for number in range(len(tokens))]


def number_of(tokens: Tokens, text: str, nth: int = 0) -> int:
    return [number for number in range(len(tokens)) if tokens[number].text == text][nth]


def test_names_numbers_and_marks_come_apart() -> None:
    assert texts("let total = orders::count(&db)?;") == [
        "let", "total", "=", "orders", "::", "count", "(", "&", "db", ")", "?", ";",
    ]  # fmt: skip
    assert texts("a -> b => c <= d >= e == f != g && h || i") == [
        "a", "->", "b", "=>", "c", "<=", "d", ">=", "e", "==", "f", "!=", "g", "&&", "h", "||", "i",
    ]  # fmt: skip
    assert texts("Vec<Vec<u8>>") == ["Vec", "<", "Vec", "<", "u8", ">", ">"]


def test_a_number_stops_before_a_range_and_takes_its_fraction() -> None:
    assert texts("1..2") == ["1", "..", "2"]
    assert texts("1.5 + 0xFF_u8") == ["1.5", "+", "0xFF_u8"]
    assert texts("pair.0") == ["pair", ".", "0"]


def test_comments_are_no_tokens_and_a_block_comment_may_hold_another() -> None:
    assert texts("a // b ( \n c") == ["a", "c"]
    assert texts("a /* b /* ( */ c */ d") == ["a", "d"]
    assert texts("/// doc (\nfn f() {}") == ["fn", "f", "(", ")", "{", "}"]


def test_strings_of_every_kind_are_one_token_each() -> None:
    assert texts(r'call("a \" ) b", next)') == ["call", "(", r'"a \" ) b"', ",", "next", ")"]
    assert texts('r#"raw " ( "# x') == ['r#"raw " ( "#', "x"]
    assert texts('br##"a "# b"## x') == ['br##"a "# b"##', "x"]
    assert texts('b"bytes" c"c string" r"raw\\" end') == ['b"bytes"', 'c"c string"', 'r"raw\\"', "end"]
    assert kinds('"s"') == [TokenKind.STRING]


def test_a_character_closes_and_a_lifetime_does_not() -> None:
    assert texts("'a' '\\'' '\\n' '\\u{1F600}' 'é' b'x' ")[:6] == [
        "'a'",
        "'\\''",
        "'\\n'",
        "'\\u{1F600}'",
        "'é'",
        "b'x'",
    ]
    assert kinds("'a'") == [TokenKind.CHAR]
    assert texts("fn f<'a>(x: &'a str) -> &'static str") == [
        "fn", "f", "<", "'a", ">", "(", "x", ":", "&", "'a", "str", ")", "->", "&", "'static", "str",
    ]  # fmt: skip
    assert kinds("'a ") == [TokenKind.LIFETIME]
    assert texts("'outer: loop { break 'outer; }")[:2] == ["'outer", ":"]


def test_a_raw_identifier_is_one_name() -> None:
    assert texts("let r#type = r#match(x);") == ["let", "r#type", "=", "r#match", "(", "x", ")", ";"]
    assert texts("br(x)") == ["br", "(", "x", ")"]
    assert texts("crate::cr8") == ["crate", "::", "cr8"]


def test_positions_count_lines_from_zero_and_columns_in_bytes() -> None:
    tokens = Tokens('let a = "é";\n  /* x\n y */ b("é", c)\n'.encode())

    b = number_of(tokens, "b")
    c = number_of(tokens, "c")

    assert (tokens[b].line, tokens[b].column) == (2, 6)
    # "é" is two bytes: `c` stands one column further than its characters count.
    assert (tokens[c].line, tokens[c].column) == (2, 14)
    assert tokens.at(2, 6) == b
    assert tokens.at(2, 5) is None


def test_a_multi_line_string_keeps_the_lines_counted() -> None:
    tokens = Tokens(b'sql("select\n  1\n") ; after')

    after = number_of(tokens, "after")

    assert (tokens[after].line, tokens[after].column) == (2, 5)


def test_brackets_match_and_tell_what_is_around_a_token() -> None:
    tokens = Tokens(b"outer(a, [b, {c}], d)")
    opener = number_of(tokens, "(")

    assert tokens.partner(opener) == number_of(tokens, ")")
    assert tokens.partner(number_of(tokens, ")")) == opener
    assert tokens.holder(number_of(tokens, "a")) == opener
    assert tokens.holder(number_of(tokens, "c")) == number_of(tokens, "{")
    assert tokens.holder(number_of(tokens, "{")) == number_of(tokens, "[")
    assert tokens.holder(number_of(tokens, "outer")) == -1


def test_an_unmatched_bracket_does_not_unbalance_the_rest() -> None:
    tokens = Tokens(b"f(a [ b) g(c)")

    assert tokens.partner(number_of(tokens, "(")) == number_of(tokens, ")")
    assert tokens.partner(number_of(tokens, "[")) is None
    assert tokens.partner(number_of(tokens, "(", 1)) == number_of(tokens, ")", 1)


def test_a_name_is_called_straight_or_after_a_turbofish() -> None:
    tokens = Tokens(b"load::<Vec<(A, B)>>(conn); parse(x); value; mac!(y); Kind::<T>::new()")

    assert tokens.called(number_of(tokens, "load")) == number_of(tokens, "(", 1)
    assert tokens.called(number_of(tokens, "parse")) == number_of(tokens, "(", 2)
    assert tokens.called(number_of(tokens, "value")) is None
    assert tokens.called(number_of(tokens, "mac")) is None
    assert tokens.called(number_of(tokens, "Kind")) is None
    assert tokens.called(number_of(tokens, "new")) is not None


def test_the_receiver_is_the_nearest_call_around_a_token() -> None:
    tokens = Tokens(b'router.route("/x", put(handlers::save)).nest("/y", (a, other::<T>(b)))')

    assert tokens[tokens.receiver(number_of(tokens, "save")) or 0].text == "put"
    assert tokens[tokens.receiver(number_of(tokens, "put")) or 0].text == "route"
    # A tuple's parenthesis is no call: the call around it is.
    assert tokens[tokens.receiver(number_of(tokens, "a")) or 0].text == "nest"
    assert tokens[tokens.receiver(number_of(tokens, "b")) or 0].text == "other"
    assert tokens.receiver(number_of(tokens, "router")) is None


def test_a_definition_and_a_macro_are_no_receivers() -> None:
    tokens = Tokens(b"fn build(x: T) { vec![make(inner)] }")

    assert tokens.receiver(number_of(tokens, "x")) is None
    assert tokens[tokens.receiver(number_of(tokens, "inner")) or 0].text == "make"
    assert tokens.receiver(number_of(tokens, "make")) is None


def test_arguments_split_at_the_commas_outside_brackets() -> None:
    tokens = Tokens(b'route("/a,b", get(list).post(create), [x, y])')
    opener = number_of(tokens, "(")
    closer = tokens.partner(opener)
    assert closer is not None

    found = [tokens.text(first, last) for first, last in tokens.split(opener + 1, closer - 1, angles=False)]

    assert found == ['"/a,b"', "get(list).post(create)", "[x, y]"]


def test_parameters_split_with_generics_as_brackets() -> None:
    tokens = Tokens(b"fn f(State(state): State<AppState>, rows: HashMap<Uuid, Vec<Row>>, n: usize,) -> R")
    opener = number_of(tokens, "(")
    closer = tokens.partner(opener)
    assert closer is not None

    found = tokens.split(opener + 1, closer - 1, angles=True)

    assert [tokens.text(first, last) for first, last in found] == [
        "State(state): State<AppState>",
        "rows: HashMap<Uuid, Vec<Row>>",
        "n: usize",
    ]
    first, last = found[0]
    colon = tokens.find(first, last, ":", angles=True)
    assert colon is not None
    assert tokens.text(first, colon - 1) == "State(state)"
    assert tokens.text(colon + 1, last) == "State<AppState>"
    assert tokens.find(first, last, ";", angles=True) is None


def test_text_runs_on_one_line_and_a_literal_gives_what_it_says() -> None:
    tokens = Tokens(b'route(\n    "/teams/{id}",\n    get(\n        show\n    ))')

    assert tokens.text(number_of(tokens, "get"), len(tokens) - 2) == "get( show )"
    assert tokens.literal(number_of(tokens, '"/teams/{id}"')) == "/teams/{id}"
    assert tokens.literal(number_of(tokens, "get")) is None


def test_keywords_are_names_that_name_nothing() -> None:
    tokens = Tokens(b"if ready(x) { self.go() }")

    assert not tokens.is_name(number_of(tokens, "if"))
    assert not tokens.is_name(number_of(tokens, "self"))
    assert tokens.is_name(number_of(tokens, "ready"))
    assert not tokens.is_name(number_of(tokens, "("))


def test_a_use_item_is_set_apart_to_its_semicolon() -> None:
    tokens = Tokens(b"use crate::orders::{place, find};\nfn run() { place(); }\n")
    assert tokens.in_use(number_of(tokens, "place"))
    assert tokens.in_use(number_of(tokens, "find"))
    assert not tokens.in_use(number_of(tokens, "place", 1))


def test_an_attribute_is_set_apart_with_what_it_holds() -> None:
    tokens = Tokens(b'#[derive(Clone)]\n#![allow(unused)]\nstruct Order { #[serde(default = "zero")] total: u32 }\n')
    assert tokens.in_attribute(number_of(tokens, "Clone"))
    assert tokens.in_attribute(number_of(tokens, "unused"))
    assert tokens.in_attribute(number_of(tokens, "default"))
    assert not tokens.in_attribute(number_of(tokens, "Order"))
    assert not tokens.in_attribute(number_of(tokens, "total"))


def test_what_a_cfg_may_switch_off_runs_to_the_end_of_its_item() -> None:
    source = b"""
#[cfg(test)]
mod tests {
    fn checks() { find(1); }
}
#[cfg(feature = "seed")]
mod seed;
fn kept() { find(2); }
"""
    tokens = Tokens(source)
    assert tokens.gated(number_of(tokens, "checks"))
    assert tokens.gated(number_of(tokens, "find"))
    assert tokens.gated(number_of(tokens, "seed"))
    assert not tokens.gated(number_of(tokens, "kept"))
    assert not tokens.gated(number_of(tokens, "find", 1))
