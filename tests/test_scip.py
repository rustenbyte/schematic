import pytest

from schematic.errors import UnreadableIndexError
from schematic.scip import Descriptor, Kind, Range, Suffix, parse_symbol, read_index

VARINT = 0
BYTES = 2
FIXED32 = 5


def varint(value: int) -> bytes:
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        if not value:
            out.append(byte)
            return bytes(out)
        out.append(byte | 0x80)


def number(field: int, value: int) -> bytes:
    return varint(field << 3 | VARINT) + varint(value)


def nested(field: int, payload: bytes | str) -> bytes:
    data = payload.encode() if isinstance(payload, str) else payload
    return varint(field << 3 | BYTES) + varint(len(data)) + data


def packed(field: int, *values: int) -> bytes:
    return nested(field, b"".join(varint(value) for value in values))


def index_of(*documents: bytes) -> bytes:
    tool = nested(2, nested(1, "an-analyser") + nested(2, "1.2.3"))
    return nested(1, tool) + b"".join(nested(2, document) for document in documents)


def test_reads_the_tool_the_documents_and_what_they_hold() -> None:
    information = (
        nested(1, "rust-analyzer cargo shop 0.1.0 orders/place().")
        + nested(3, "Places an order.")
        + number(5, Kind.FUNCTION)
        + nested(6, "place")
        + nested(7, nested(4, "rust") + nested(5, "pub fn place(order: Order) -> Receipt"))
    )
    defined = packed(1, 4, 7, 12) + nested(2, "rust-analyzer cargo shop 0.1.0 orders/place().") + number(3, 1)
    defined += packed(7, 3, 0, 9, 1)
    document = nested(1, "src/orders.rs") + nested(2, defined) + nested(3, information)

    found = read_index(index_of(document))

    assert (found.tool, found.tool_version) == ("an-analyser", "1.2.3")
    (read,) = found.documents
    assert read.path == "src/orders.rs"
    (occurrence,) = read.occurrences
    assert occurrence.range == Range(4, 7, 4, 12)
    assert occurrence.defines
    assert occurrence.enclosing == Range(3, 0, 9, 1)
    (symbol,) = read.symbols
    assert (symbol.kind, symbol.name) == (Kind.FUNCTION, "place")
    assert symbol.signature == "pub fn place(order: Order) -> Receipt"
    assert symbol.documentation == ("Places an order.",)


def test_a_range_reads_packed_loose_or_typed_and_the_typed_one_counts() -> None:
    four = packed(1, 2, 4, 3, 1) + nested(2, "local 1")
    loose = number(1, 6) + number(1, 2) + number(1, 9) + nested(2, "local 2")
    typed = packed(1, 0, 0, 0) + nested(8, number(1, 5) + number(2, 3) + number(3, 8)) + nested(2, "local 3")
    several = nested(9, number(1, 1) + number(2, 2) + number(3, 4) + number(4, 6)) + nested(2, "local 4")
    document = nested(1, "a.rs") + b"".join(nested(2, found) for found in (four, loose, typed, several))

    occurrences = read_index(index_of(document)).documents[0].occurrences

    assert [found.range for found in occurrences] == [
        Range(2, 4, 3, 1),
        Range(6, 2, 6, 9),
        Range(5, 3, 5, 8),
        Range(1, 2, 4, 6),
    ]
    assert not occurrences[0].defines
    assert occurrences[0].enclosing is None


def test_fields_it_does_not_know_are_passed_over() -> None:
    unknown = number(99, 7) + nested(98, "later") + varint(97 << 3 | FIXED32) + b"\x00\x00\x00\x00"
    occurrence = unknown + packed(1, 1, 2, 3) + nested(2, "local 1") + number(5, 15)
    document = unknown + nested(1, "a.rs") + nested(2, occurrence)

    found = read_index(unknown + index_of(document))

    assert found.documents[0].occurrences[0].range == Range(1, 2, 1, 3)


def test_an_index_cut_short_or_of_another_format_is_refused() -> None:
    whole = index_of(nested(1, "a.rs") + nested(2, packed(1, 1, 2, 3) + nested(2, "local 1")))

    with pytest.raises(UnreadableIndexError):
        read_index(whole[:-3])
    with pytest.raises(UnreadableIndexError):
        read_index(index_of(nested(1, "a.rs") + nested(2, packed(1, 1, 2))))
    with pytest.raises(UnreadableIndexError):
        read_index(b"\x07not an index")


def test_a_range_tells_what_it_holds() -> None:
    body = Range(3, 4, 9, 1)

    assert body.holds(3, 4)
    assert body.holds(5, 0)
    assert not body.holds(9, 1)
    assert not body.holds(3, 3)
    assert Range(4, 0, 4, 8).within(body)
    assert not Range(2, 0, 4, 8).within(body)


def test_a_symbol_reads_as_its_package_and_its_path_of_names() -> None:
    found = parse_symbol("rust-analyzer cargo shop 0.1.0 orders/service/Ledger#total().")

    assert found is not None
    assert (found.scheme, found.manager, found.package, found.version) == ("rust-analyzer", "cargo", "shop", "0.1.0")
    assert found.descriptors == (
        Descriptor("orders", Suffix.NAMESPACE),
        Descriptor("service", Suffix.NAMESPACE),
        Descriptor("Ledger", Suffix.TYPE),
        Descriptor("total", Suffix.METHOD),
    )


def test_a_name_between_backticks_keeps_its_marks_and_spaces() -> None:
    found = parse_symbol("rust-analyzer cargo shop 0.1.0 errors/impl#[Failure][`From<io::Error, T>`]from().")

    assert found is not None
    assert found.descriptors == (
        Descriptor("errors", Suffix.NAMESPACE),
        Descriptor("impl", Suffix.TYPE),
        Descriptor("Failure", Suffix.TYPE_PARAMETER),
        Descriptor("From<io::Error, T>", Suffix.TYPE_PARAMETER),
        Descriptor("from", Suffix.METHOD),
    )
    doubled = parse_symbol("scheme . . . `a``b`#")
    assert doubled is not None
    assert doubled.descriptors == (Descriptor("a`b", Suffix.TYPE),)


def test_every_kind_of_descriptor_reads() -> None:
    found = parse_symbol("s m p v ns/Type#term.meta:mac!method(+1).[T](param)")

    assert found is not None
    assert [descriptor.suffix for descriptor in found.descriptors] == [
        Suffix.NAMESPACE,
        Suffix.TYPE,
        Suffix.TERM,
        Suffix.META,
        Suffix.MACRO,
        Suffix.METHOD,
        Suffix.TYPE_PARAMETER,
        Suffix.PARAMETER,
    ]
    assert found.descriptors[5].name == "method"


def test_a_space_in_the_head_of_a_symbol_is_written_twice() -> None:
    found = parse_symbol("my  scheme cargo core https://github.com/rust-lang/rust/library/core option/Option#")

    assert found is not None
    assert found.scheme == "my scheme"
    assert found.version == "https://github.com/rust-lang/rust/library/core"


def test_a_local_symbol_has_no_parts_and_a_broken_one_is_refused() -> None:
    assert parse_symbol("local 12") is None
    with pytest.raises(UnreadableIndexError):
        parse_symbol("rust-analyzer cargo shop")
    with pytest.raises(UnreadableIndexError):
        parse_symbol("rust-analyzer cargo shop 0.1.0 orders/place(")
