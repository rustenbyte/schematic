"""Reads a SCIP index: what an analyser resolved in a project, as one file in protobuf's wire format.

Only the messages and fields the scans use are read, by number as `scip.proto` gives them; every other field is
passed over, so an index of a newer schema still reads. Nothing here knows a language.
"""

from collections.abc import Iterator
from enum import IntEnum, StrEnum
from typing import NamedTuple

from schematic.errors import UnreadableIndexError

VARINT = 0
FIXED64 = 1
BYTES = 2
FIXED32 = 5
DEFINITION = 0x1
LOCAL = "local "
SIMPLE = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_+-$")


class Kind(IntEnum):
    """The kinds of symbol the scans tell apart, numbered as `SymbolInformation.Kind` numbers them."""

    CLASS = 7
    CONSTANT = 8
    ENUM = 11
    ENUM_MEMBER = 12
    FIELD = 15
    FUNCTION = 17
    INTERFACE = 21
    MACRO = 25
    METHOD = 26
    MODULE = 29
    STRUCT = 49
    TRAIT = 53
    TYPE_ALIAS = 55
    UNION = 59
    TRAIT_METHOD = 70
    STATIC_METHOD = 80
    STATIC_VARIABLE = 82


class Suffix(StrEnum):
    """What a descriptor of a symbol names, by the mark that ends it in the symbol's text."""

    NAMESPACE = "/"
    TYPE = "#"
    TERM = "."
    META = ":"
    MACRO = "!"
    METHOD = "()."
    TYPE_PARAMETER = "[]"
    PARAMETER = "()"


PLAIN_SUFFIXES = {
    suffix.value: suffix for suffix in (Suffix.NAMESPACE, Suffix.TYPE, Suffix.TERM, Suffix.META, Suffix.MACRO)
}


class Field(NamedTuple):
    """One field of a message: `value` is its varint, `data` its bytes; the one it is not is zero or empty."""

    number: int
    wire: int
    value: int
    data: bytes


class Range(NamedTuple):
    """A half-open stretch of source: lines from 0, columns in the units the document's encoding counts."""

    start_line: int
    start_column: int
    end_line: int
    end_column: int

    def holds(self, line: int, column: int) -> bool:
        return (self.start_line, self.start_column) <= (line, column) < (self.end_line, self.end_column)

    def within(self, other: Range) -> bool:
        return (other.start_line, other.start_column) <= (self.start_line, self.start_column) and (
            self.end_line,
            self.end_column,
        ) <= (other.end_line, other.end_column)


class Occurrence(NamedTuple):
    """A symbol where it stands in a document. `enclosing` is the whole of the definition that an analyser attaches
    to the symbol: it is the extent of what is defined here only where the occurrence is the definition."""

    range: Range
    symbol: str
    roles: int
    enclosing: Range | None

    @property
    def defines(self) -> bool:
        return bool(self.roles & DEFINITION)


class Information(NamedTuple):
    symbol: str
    kind: int
    name: str
    signature: str
    documentation: tuple[str, ...]


class Document(NamedTuple):
    path: str
    occurrences: tuple[Occurrence, ...]
    symbols: tuple[Information, ...]


class Index(NamedTuple):
    tool: str
    tool_version: str
    documents: tuple[Document, ...]


class Descriptor(NamedTuple):
    name: str
    suffix: Suffix


class Symbol(NamedTuple):
    """A symbol that is not local to a document: the package that holds it and its path of names within."""

    scheme: str
    manager: str
    package: str
    version: str
    descriptors: tuple[Descriptor, ...]


def read_index(data: bytes) -> Index:
    try:
        return index(data)
    except (IndexError, ValueError) as error:  # UnicodeDecodeError is a ValueError
        raise UnreadableIndexError(f"the index is no SCIP index, or is cut short: {error}") from error


def varint(data: bytes, at: int) -> tuple[int, int]:
    value = shift = 0
    while True:
        byte = data[at]
        at += 1
        value |= (byte & 0x7F) << shift
        if byte < 0x80:
            return value, at
        shift += 7


def fields(data: bytes) -> Iterator[Field]:
    """The fields of a message in the order they were written."""
    at = 0
    while at < len(data):
        key, at = varint(data, at)
        number, wire = key >> 3, key & 7
        if wire == VARINT:
            value, at = varint(data, at)
            yield Field(number, wire, value, b"")
            continue
        if wire == BYTES:
            size, at = varint(data, at)
        elif wire in (FIXED64, FIXED32):
            size = 8 if wire == FIXED64 else 4
        else:
            raise ValueError(f"wire type {wire}")
        if at + size > len(data):
            raise IndexError("a field runs past the end")
        yield Field(number, wire, 0, data[at : at + size])
        at += size


def numbers(data: bytes) -> list[int]:
    """The varints packed into one field."""
    found = []
    at = 0
    while at < len(data):
        value, at = varint(data, at)
        found.append(value)
    return found


def index(data: bytes) -> Index:
    tool = tool_version = ""
    documents = []
    for field in fields(data):
        if field.number == 1:
            tool, tool_version = metadata(field.data)
        elif field.number == 2:
            documents.append(document(field.data))
    return Index(tool=tool, tool_version=tool_version, documents=tuple(documents))


def metadata(data: bytes) -> tuple[str, str]:
    name = version = ""
    for field in fields(data):
        if field.number == 2:
            for inner in fields(field.data):
                if inner.number == 1:
                    name = inner.data.decode()
                elif inner.number == 2:
                    version = inner.data.decode()
    return name, version


def document(data: bytes) -> Document:
    path = ""
    occurrences = []
    symbols = []
    for field in fields(data):
        if field.number == 1:
            path = field.data.decode()
        elif field.number == 2:
            occurrences.append(occurrence(field.data))
        elif field.number == 3:
            symbols.append(information(field.data))
    return Document(path=path, occurrences=tuple(occurrences), symbols=tuple(symbols))


def occurrence(data: bytes) -> Occurrence:
    """An occurrence; a range may be written as packed or loose numbers, or as a typed range, which then counts."""
    symbol = ""
    roles = 0
    loose: dict[int, list[int]] = {1: [], 7: []}
    typed: dict[int, Range] = {}
    for field in fields(data):
        if field.number in loose:
            loose[field.number].extend(numbers(field.data) if field.wire == BYTES else (field.value,))
        elif field.number == 2:
            symbol = field.data.decode()
        elif field.number == 3:
            roles = field.value
        elif field.number in (8, 9):
            typed[1] = typed_range(field.data, single=field.number == 8)
        elif field.number in (10, 11):
            typed[7] = typed_range(field.data, single=field.number == 10)
    where = typed.get(1) or listed_range(loose[1])
    if where is None:
        raise ValueError(f"an occurrence of {symbol!r} has no range")
    return Occurrence(range=where, symbol=symbol, roles=roles, enclosing=typed.get(7) or listed_range(loose[7]))


def listed_range(found: list[int]) -> Range | None:
    """A range of three numbers is on one line; of four, it names its end line too."""
    if len(found) == 3:
        return Range(found[0], found[1], found[0], found[2])
    if len(found) == 4:
        return Range(found[0], found[1], found[2], found[3])
    if found:
        raise ValueError(f"a range of {len(found)} numbers")
    return None


def typed_range(data: bytes, *, single: bool) -> Range:
    got = {field.number: field.value for field in fields(data)}
    if single:
        return Range(got.get(1, 0), got.get(2, 0), got.get(1, 0), got.get(3, 0))
    return Range(got.get(1, 0), got.get(2, 0), got.get(3, 0), got.get(4, 0))


def information(data: bytes) -> Information:
    symbol = name = signature = ""
    kind = 0
    documentation = []
    for field in fields(data):
        if field.number == 1:
            symbol = field.data.decode()
        elif field.number == 3:
            documentation.append(field.data.decode())
        elif field.number == 5:
            kind = field.value
        elif field.number == 6:
            name = field.data.decode()
        elif field.number == 7:
            signature = "".join(inner.data.decode() for inner in fields(field.data) if inner.number == 5)
    return Information(symbol=symbol, kind=kind, name=name, signature=signature, documentation=tuple(documentation))


def parse_symbol(text: str) -> Symbol | None:
    """The parts of a symbol's text; None for a symbol local to its document."""
    if text.startswith(LOCAL):
        return None
    try:
        at = 0
        header = []
        for _ in range(4):
            part, at = spaced(text, at)
            header.append(part)
        return Symbol(header[0], header[1], header[2], header[3], tuple(descriptors(text, at)))
    except (IndexError, ValueError, KeyError) as error:
        raise UnreadableIndexError(f"the symbol {text!r} does not read as a SCIP symbol") from error


def spaced(text: str, at: int) -> tuple[str, int]:
    """A part of a symbol's head up to the space that ends it; a space within it is written twice."""
    part = []
    while True:
        end = text.index(" ", at)
        if text.startswith("  ", end):
            part.append(text[at : end + 1])
            at = end + 2
            continue
        part.append(text[at:end])
        return "".join(part), end + 1


def descriptors(text: str, at: int) -> Iterator[Descriptor]:
    while at < len(text):
        if text[at] == "[":
            name, at = identifier(text, at + 1)
            at = closed(text, at, "]")
            yield Descriptor(name, Suffix.TYPE_PARAMETER)
        elif text[at] == "(":
            name, at = identifier(text, at + 1)
            at = closed(text, at, ")")
            yield Descriptor(name, Suffix.PARAMETER)
        else:
            name, at = identifier(text, at)
            if text[at] == "(":
                at = closed(text, text.index(")", at), ").")
                yield Descriptor(name, Suffix.METHOD)
            else:
                yield Descriptor(name, PLAIN_SUFFIXES[text[at]])
                at += 1


def identifier(text: str, at: int) -> tuple[str, int]:
    """A name of a descriptor: plain, or between backticks with a backtick within it written twice."""
    if text[at] != "`":
        end = at
        while end < len(text) and text[end] in SIMPLE:
            end += 1
        return text[at:end], end
    end = at + 1
    while True:
        end = text.index("`", end)
        if text.startswith("``", end):
            end += 2
            continue
        return text[at + 1 : end].replace("``", "`"), end + 1


def closed(text: str, at: int, mark: str) -> int:
    if not text.startswith(mark, at):
        raise ValueError(f"no {mark!r} at {at}")
    return at + len(mark)
