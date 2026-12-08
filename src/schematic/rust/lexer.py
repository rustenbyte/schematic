"""The tokens of a Rust source file, with its brackets matched.

rust-analyzer's index says what every name resolves to, and nothing about the syntax around it. The tokens supply
what the scan needs of that: whether a name is called or only mentioned, the arguments of a call, the parameters of
a signature. It is no parser: generics are told from comparisons only where the caller knows which to expect.
"""

from collections.abc import Callable, Iterator
from enum import StrEnum
from typing import NamedTuple

NEWLINE = 0x0A
BACKSLASH = 0x5C
QUOTE = 0x22
APOSTROPHE = 0x27
HASH = 0x23
DOT = 0x2E
BLANK = frozenset(b" \t\r")
DIGITS = frozenset(b"0123456789")
PREFIXES = frozenset(b"bc")
RAW = 0x72
BYTE = 0x62
OPENERS = {"(": ")", "[": "]", "{": "}"}
CLOSERS = frozenset(OPENERS.values())
TWO = frozenset({b"::", b"->", b"=>", b"..", b"&&", b"||", b"==", b"!=", b"<=", b">="})
KEYWORDS = frozenset(
    [
        "as",
        "async",
        "await",
        "break",
        "const",
        "continue",
        "crate",
        "dyn",
        "else",
        "enum",
        "extern",
        "false",
        "fn",
        "for",
        "if",
        "impl",
        "in",
        "let",
        "loop",
        "match",
        "mod",
        "move",
        "mut",
        "pub",
        "ref",
        "return",
        "self",
        "Self",
        "static",
        "struct",
        "super",
        "trait",
        "true",
        "type",
        "unsafe",
        "use",
        "where",
        "while",
    ]
)


class TokenKind(StrEnum):
    NAME = "name"
    LIFETIME = "lifetime"
    NUMBER = "number"
    STRING = "string"
    CHAR = "char"
    MARK = "mark"


class Token(NamedTuple):
    """A token where it stands: `line` from 0, `column` in UTF-8 bytes from the line's start, as the index counts."""

    kind: TokenKind
    text: str
    line: int
    column: int
    start: int
    end: int


def starts_name(byte: int) -> bool:
    return byte == 0x5F or 0x41 <= byte <= 0x5A or 0x61 <= byte <= 0x7A or byte >= 0x80


def continues_name(byte: int) -> bool:
    return starts_name(byte) or byte in DIGITS


def width(lead: int) -> int:
    """How many bytes the UTF-8 character with this first byte takes."""
    if lead < 0xC0:
        return 1
    return 2 if lead < 0xE0 else 3 if lead < 0xF0 else 4


class Lexer:
    def __init__(self, source: bytes) -> None:
        self._source = source
        self._at = 0
        self._line = 0
        self._line_start = 0

    def tokens(self) -> Iterator[Token]:
        source = self._source
        while self._skip_blank():
            start, line, column = self._at, self._line, self._at - self._line_start
            kind, end = self._token(start)
            end = min(max(end, start + 1), len(source))
            self._pass(start, end)
            yield Token(kind, source[start:end].decode(errors="replace"), line, column, start, end)

    def _skip_blank(self) -> bool:
        """Move past blanks and comments; False at the end of the source."""
        source = self._source
        while self._at < len(source):
            byte = source[self._at]
            if byte == NEWLINE or byte in BLANK:
                self._pass(self._at, self._at + 1)
            elif source.startswith(b"//", self._at):
                end = source.find(b"\n", self._at)
                self._at = len(source) if end < 0 else end
            elif source.startswith(b"/*", self._at):
                self._pass(self._at, self._comment_end(self._at))
            else:
                return True
        return False

    def _comment_end(self, at: int) -> int:
        """The end of a block comment, which may hold block comments."""
        source = self._source
        depth = 0
        while at < len(source):
            if source.startswith(b"/*", at):
                depth += 1
                at += 2
            elif source.startswith(b"*/", at):
                depth -= 1
                at += 2
                if not depth:
                    return at
            else:
                at += 1
        return at

    def _pass(self, start: int, end: int) -> None:
        """Move to `end`, counting the lines passed."""
        newlines = self._source.count(b"\n", start, end)
        if newlines:
            self._line += newlines
            self._line_start = self._source.rfind(b"\n", start, end) + 1
        self._at = end

    def _token(self, at: int) -> tuple[TokenKind, int]:
        source = self._source
        byte = source[at]
        string = self._string_end(at)
        if string is not None:
            return TokenKind.STRING, string
        if byte == BYTE and source.startswith(b"'", at + 1):
            return TokenKind.CHAR, self._quoted(at + 1)[1]
        if byte == APOSTROPHE:
            return self._quoted(at)
        if starts_name(byte):
            # A raw identifier, `r#type`, is one name.
            end = (
                at + 2 if source.startswith(b"r#", at) and at + 2 < len(source) and starts_name(source[at + 2]) else at
            )
            return TokenKind.NAME, self._while(end, continues_name)
        if byte in DIGITS:
            return TokenKind.NUMBER, self._number_end(at)
        return TokenKind.MARK, at + (2 if source[at : at + 2] in TWO else 1)

    def _while(self, at: int, wanted: Callable[[int], bool]) -> int:
        source = self._source
        while at < len(source) and wanted(source[at]):
            at += 1
        return at

    def _number_end(self, at: int) -> int:
        """A number runs on over a point only when a digit follows it, so `1..2` and `tuple.0` stay apart."""
        source = self._source
        while at < len(source):
            if continues_name(source[at]) or (source[at] == DOT and at + 1 < len(source) and source[at + 1] in DIGITS):
                at += 1
            else:
                break
        return at

    def _string_end(self, at: int) -> int | None:
        """The end of the string that starts here, if one does: plain, byte or C string, raw or not."""
        source = self._source
        if at < len(source) and source[at] in PREFIXES:
            at += 1
        raw = at < len(source) and source[at] == RAW
        if raw:
            at += 1
        hashes = self._while(at, lambda byte: raw and byte == HASH) - at
        at += hashes
        if at >= len(source) or source[at] != QUOTE:
            return None
        if raw:
            closing = b'"' + b"#" * hashes
            end = source.find(closing, at + 1)
            return len(source) if end < 0 else end + len(closing)
        end = at + 1
        while end < len(source) and source[end] != QUOTE:
            end += 2 if source[end] == BACKSLASH else 1
        return end + 1

    def _quoted(self, at: int) -> tuple[TokenKind, int]:
        """A character closes right after its one character; a lifetime, `'a`, never closes."""
        source = self._source
        inner = at + 1
        if inner >= len(source):
            return TokenKind.MARK, inner
        if source[inner] == BACKSLASH:
            end = source.find(b"'", inner + 2)
            return TokenKind.CHAR, len(source) if end < 0 else end + 1
        after = inner + width(source[inner])
        if source.startswith(b"'", after):
            return TokenKind.CHAR, after + 1
        return TokenKind.LIFETIME, self._while(inner, continues_name)


class Tokens:
    """The tokens of one source file, and which bracket closes which."""

    def __init__(self, source: bytes) -> None:
        self.source = source
        self._tokens = tuple(Lexer(source).tokens())
        self._where = {(token.line, token.column): number for number, token in enumerate(self._tokens)}
        self._partner: dict[int, int] = {}
        self._holder = [-1] * len(self._tokens)
        stack: list[int] = []
        for number, token in enumerate(self._tokens):
            if token.kind is not TokenKind.MARK:
                self._holder[number] = stack[-1] if stack else -1
                continue
            if token.text in CLOSERS:
                # A closer that does not fit drops the openers left open before the one it closes.
                while stack and OPENERS[self._tokens[stack[-1]].text] != token.text:
                    stack.pop()
                if stack:
                    opener = stack.pop()
                    self._partner[opener] = number
                    self._partner[number] = opener
            self._holder[number] = stack[-1] if stack else -1
            if token.text in OPENERS:
                stack.append(number)
        self._attribute = [False] * len(self._tokens)
        self._use = [False] * len(self._tokens)
        self._gated = [False] * len(self._tokens)
        self._mark()

    def _mark(self) -> None:
        """Set apart the attributes, the `use` items, and what a `cfg` attribute may switch off."""
        for number, token in enumerate(self._tokens):
            if token.text == "use" and token.kind is TokenKind.NAME:
                end = self.find(number, len(self._tokens) - 1, ";", angles=False)
                self._fill(self._use, number, len(self._tokens) - 1 if end is None else end)
            if token.text != "#":
                continue
            opener = number + 2 if self.has(number + 1, "!") else number + 1
            closer = self._partner.get(opener)
            if not self.has(opener, "[") or closer is None:
                continue
            self._fill(self._attribute, number, closer)
            if self.has(opener + 1, "cfg"):
                self._fill(self._gated, number, self._item_end(closer + 1))

    @staticmethod
    def _fill(marks: list[bool], first: int, last: int) -> None:
        marks[first : last + 1] = [True] * (last + 1 - first)

    def _item_end(self, start: int) -> int:
        """The last token of the item or statement that starts at `start`: its `;`, or the `}` of its block."""
        number = start
        while number < len(self._tokens):
            text = self._tokens[number].text
            if text == ";":
                return number
            if text in OPENERS:
                number = self._partner.get(number, number)
                if text == "{":
                    return number
            number += 1
        return len(self._tokens) - 1

    def in_attribute(self, number: int) -> bool:
        return self._attribute[number]

    def in_use(self, number: int) -> bool:
        """Whether the token is part of a `use` item, which names things without using them."""
        return self._use[number]

    def gated(self, number: int) -> bool:
        """Whether the token is under a `cfg` attribute, so that the build may leave it out."""
        return self._gated[number]

    def __len__(self) -> int:
        return len(self._tokens)

    def __getitem__(self, number: int) -> Token:
        return self._tokens[number]

    def at(self, line: int, column: int) -> int | None:
        """The number of the token that starts at a position, None when none does."""
        return self._where.get((line, column))

    def partner(self, number: int) -> int | None:
        """The bracket that closes, or opens, the bracket at `number`."""
        return self._partner.get(number)

    def holder(self, number: int) -> int:
        """The opening bracket nearest around the token, -1 when no bracket is around it."""
        return self._holder[number]

    def has(self, number: int, text: str) -> bool:
        return 0 <= number < len(self._tokens) and self._tokens[number].text == text

    def is_name(self, number: int) -> bool:
        """Whether the token is a name that is no keyword."""
        if not 0 <= number < len(self._tokens):
            return False
        token = self._tokens[number]
        return token.kind is TokenKind.NAME and token.text not in KEYWORDS

    def past_angles(self, opener: int) -> int:
        """The token after the `>` that closes the `<` at `opener`: the end of generic arguments."""
        depth = 0
        number = opener
        while number < len(self._tokens):
            text = self._tokens[number].text
            if text in OPENERS:
                number = self._partner.get(number, number)
            elif text == "<":
                depth += 1
            elif text == ">":
                depth -= 1
                if not depth:
                    return number + 1
            number += 1
        return number

    def called(self, number: int) -> int | None:
        """The parenthesis that opens the call of the name at `number`: after it, or after its turbofish."""
        after = number + 1
        if self.has(after, "::") and self.has(after + 1, "<"):
            after = self.past_angles(after + 1)
        return after if self.has(after, "(") else None

    def caller(self, opener: int) -> int | None:
        """The name called by the parenthesis at `opener`, None when it only groups or opens a tuple."""
        before = opener - 1
        if self.has(before, ">"):
            # Back over a turbofish to the `::` that starts it.
            depth = 0
            while before >= 0:
                text = self._tokens[before].text
                depth += (text == ">") - (text == "<")
                before -= 1
                if not depth:
                    break
            if not self.has(before, "::"):
                return None
            before -= 1
        return before if self.is_name(before) and not self.has(before - 1, "fn") else None

    def receiver(self, number: int) -> int | None:
        """The name called with the token among its arguments: the nearest call around it."""
        opener = self._holder[number]
        while opener >= 0:
            if self._tokens[opener].text == "(":
                found = self.caller(opener)
                if found is not None:
                    return found
            opener = self._holder[opener]
        return None

    def split(self, first: int, last: int, *, angles: bool) -> list[tuple[int, int]]:
        """The stretches between the commas from `first` to `last`, both counted, that are in no bracket within.

        With `angles`, `<` and `>` are brackets too, as they are in a signature; in an expression they compare.
        """
        found = []
        start = number = first
        depth = 0
        while number <= last:
            text = self._tokens[number].text
            if text in OPENERS:
                number = self._partner.get(number, number)
            elif angles and text in ("<", ">"):
                depth += 1 if text == "<" else -1
            elif text == "," and not depth:
                found.append((start, number - 1))
                start = number + 1
            number += 1
        if start <= last:
            found.append((start, last))
        return [(a, b) for a, b in found if a <= b]

    def find(self, first: int, last: int, text: str, *, angles: bool) -> int | None:
        """The first token from `first` to `last` that reads `text` and is in no bracket within."""
        number = first
        depth = 0
        while number <= last:
            here = self._tokens[number].text
            if here == text and not depth:
                return number
            if here in OPENERS:
                number = self._partner.get(number, number)
            elif angles and here in ("<", ">"):
                depth += 1 if here == "<" else -1
            number += 1
        return None

    def text(self, first: int, last: int) -> str:
        """The source from the token `first` to the token `last`, both counted, on one line."""
        if first > last:
            return ""
        return " ".join(
            self.source[self._tokens[first].start : self._tokens[last].end].decode(errors="replace").split()
        )

    def literal(self, number: int) -> str | None:
        """What a plain string literal says, None for a token that is none; escapes other than `\\"` stay as written."""
        if not 0 <= number < len(self._tokens):
            return None
        token = self._tokens[number]
        if token.kind is not TokenKind.STRING or not token.text.startswith('"'):
            return None
        return token.text[1:-1].replace('\\"', '"')
