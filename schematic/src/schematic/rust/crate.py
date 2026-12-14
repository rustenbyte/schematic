"""A crate as rust-analyzer indexed it, read together with its sources.

The index resolves every name; the sources give the syntax around each. Here the two are joined: what the index
found at each token, where every function and type is defined and how far it reaches, and the one dotted name each
goes by in the scan.
"""

from bisect import bisect_left
from collections import Counter, defaultdict
from pathlib import Path
from typing import NamedTuple

from schematic.errors import UnreadableIndexError
from schematic.rust.lexer import Tokens
from schematic.rust.names import ROOT, Place, dotted, module_name, place_of
from schematic.scip import LOCAL, Descriptor, Document, Index, Information, Kind, Occurrence, Range, parse_symbol

FUNCTION_KINDS = frozenset({Kind.FUNCTION, Kind.METHOD, Kind.STATIC_METHOD, Kind.TRAIT_METHOD})
TYPE_KINDS = frozenset({Kind.STRUCT, Kind.ENUM, Kind.TRAIT, Kind.UNION})
OWN_MODULES = frozenset({"mod", "main", "lib"})
LOCALS = ".<locals>."


class Definition(NamedTuple):
    """Where a symbol is defined: the token of its name, and the tokens of the whole of it, `end` not counted."""

    symbol: str
    source: int
    token: int
    first: int
    end: int
    line: int


class Source:
    """One source file: its tokens, what the index found at each, and the function each token is written in."""

    def __init__(self, *, document: Document, directory: Path) -> None:
        self.path = document.path
        self.file = directory / document.path
        try:
            self.tokens = Tokens(self.file.read_bytes())
        except OSError as error:
            raise UnreadableIndexError(f"the index names {document.path}, which is not in {directory}") from error
        self._positions = [(self.tokens[number].line, self.tokens[number].column) for number in range(len(self.tokens))]
        # What the index defines from the first byte on is the file as a whole: the module it is.
        self.heads = tuple(
            occurrence.symbol
            for occurrence in document.occurrences
            if occurrence.defines and not (occurrence.range.start_line or occurrence.range.start_column)
        )
        self.found: dict[int, list[Occurrence]] = defaultdict(list)
        for occurrence in document.occurrences:
            token = self.tokens.at(occurrence.range.start_line, occurrence.range.start_column)
            if token is not None:
                self.found[token].append(occurrence)
        self.function_at = [""] * len(self.tokens)

    def span(self, extent: Range) -> tuple[int, int]:
        """The tokens an extent holds: the first of them, and the one after the last."""
        first = bisect_left(self._positions, (extent.start_line, extent.start_column))
        return first, bisect_left(self._positions, (extent.end_line, extent.end_column))


class Crate:
    """The symbols of one crate by what they are, each definition with its reach, and their names in the scan.

    `directory` is the folder of the crate's manifest, which the index names its source files from.

    A function written inside a function is named below it, as `outer.<locals>.inner`, and so is a type written
    there. Methods that would share a name, as the `from` of several `From` impls do, are told apart by the trait.
    """

    def __init__(self, *, index: Index, directory: Path, package: str) -> None:
        self.package = package
        self.name = module_name(package)
        documents = [document for document in index.documents if self._owns(document)]
        self.sources = tuple(Source(document=document, directory=directory) for document in documents)
        self.information: dict[str, Information] = {
            found.symbol: found
            for document in documents
            for found in document.symbols
            if not found.symbol.startswith(LOCAL)
        }
        self._places: dict[str, Place | None] = {}
        self._root = self._root_of()
        self.definitions: dict[str, Definition] = {}
        self._define()
        self.modules = {source.path: self._module_of(number) for number, source in enumerate(self.sources)}
        self._known = frozenset(self.modules.values())
        self.functions = {
            symbol: found for symbol, found in self.definitions.items() if self.kind(symbol) in FUNCTION_KINDS
        }
        self.types = {symbol: found for symbol, found in self.definitions.items() if self.kind(symbol) in TYPE_KINDS}
        self._parents: dict[str, str] = {}
        self._nest()
        self.names: dict[str, str] = {}
        self._name()

    def _owns(self, document: Document) -> bool:
        """Whether a source file is of this crate: the index also holds those of the crates it depends on by path."""
        packages = {parsed.package for found in document.symbols if (parsed := parse_symbol(found.symbol)) is not None}
        return self.package in packages or not packages

    def kind(self, symbol: str) -> int:
        found = self.information.get(symbol)
        return found.kind if found is not None else 0

    def place(self, symbol: str) -> Place | None:
        """Where a symbol stands in its crate, None for a symbol local to its file."""
        if symbol not in self._places:
            parsed = parse_symbol(symbol)
            own = parsed is not None and parsed.package == self.package
            self._places[symbol] = None if parsed is None else place_of(parsed, root=self._root if own else ROOT)
        return self._places[symbol]

    def internal(self, place: Place) -> bool:
        return place.package == self.package

    def type_name(self, symbol: str) -> str | None:
        """The dotted name of a type of the crate, also of one a macro made, None for any other symbol."""
        if symbol in self.names:
            return self.names[symbol] if symbol in self.types else None
        place = self.place(symbol)
        if place is None or not self.internal(place) or not place.is_type or self.kind(symbol) not in TYPE_KINDS:
            return None
        return dotted(self.name, place)

    def function_name(self, symbol: str) -> str | None:
        """The dotted name of a function the crate defines, None for any other symbol."""
        return self.names[symbol] if symbol in self.functions else None

    def library_name(self, symbol: str) -> str | None:
        """The dotted name of a symbol of another crate, from that crate's name on; None for one of this crate."""
        place = self.place(symbol)
        if place is None or self.internal(place):
            return None
        return dotted(module_name(place.package), place)

    def module_of(self, name: str) -> str:
        """The file module that holds what a dotted name names: a module written inline is part of its file's."""
        found = name.partition(LOCALS)[0]
        while found and found not in self._known:
            found = found.rpartition(".")[0]
        return found or self.name

    def _root_of(self) -> tuple[Descriptor, ...]:
        """How the crate's symbols name its own module: by the symbol of the module that has no name."""
        for found in self.information.values():
            if found.kind == Kind.MODULE and not found.name:
                parsed = parse_symbol(found.symbol)
                if parsed is not None and parsed.package == self.package:
                    return parsed.descriptors
        return ROOT

    def _define(self) -> None:
        for number, source in enumerate(self.sources):
            for token, occurrences in source.found.items():
                for occurrence in occurrences:
                    if not occurrence.defines or occurrence.symbol not in self.information:
                        continue
                    first, end = source.span(occurrence.enclosing or occurrence.range)
                    self.definitions.setdefault(
                        occurrence.symbol,
                        Definition(occurrence.symbol, number, token, first, end, occurrence.range.start_line + 1),
                    )

    def _module_of(self, number: int) -> str:
        """The module a source file is: the one the index defines as the whole of the file.

        Should an index define none, it is the module nearest the crate's own that the file's definitions are in,
        counting the module above each one it writes inline; a file that defines nothing is named by its path.
        """
        for symbol in self.sources[number].heads:
            place = self.place(symbol)
            if place is not None and self.kind(symbol) == Kind.MODULE:
                return ".".join((self.name, *place.modules))
        candidates: list[tuple[str, ...]] = []
        for found in self.definitions.values():
            place = self.place(found.symbol)
            if found.source == number and place is not None:
                candidates.append(place.modules[:-1] if place.is_module else place.modules)
        if candidates:
            return ".".join((self.name, *min(candidates, key=len)))
        parts = Path(self.sources[number].path).with_suffix("").parts
        parts = parts[1:] if parts[:1] == ("src",) else parts
        return ".".join((self.name, *(parts[:-1] if parts[-1] in OWN_MODULES else parts)))

    def _nest(self) -> None:
        """Say for each token which function it is written in: the innermost one, so the widest are laid first."""
        for symbol, found in sorted(self.functions.items(), key=lambda item: item[1].first - item[1].end):
            written = self.sources[found.source].function_at
            if written[found.token]:
                self._parents[symbol] = written[found.token]
            written[found.first : found.end] = [symbol] * (found.end - found.first)

    def _name(self) -> None:
        outermost = [symbol for symbol in self.functions if symbol not in self._parents]
        self.names.update(self._apart({symbol: self._dotted(symbol) for symbol in outermost}))
        nested = [symbol for symbol in self.functions if symbol in self._parents]
        # A function nested twice is named after its parent is: the nearer the top, the sooner.
        for symbol in sorted(nested, key=self._depth):
            self.names[symbol] = f"{self.names[self._parents[symbol]]}{LOCALS}{self._own(symbol)}"
        self.names.update(self._apart({symbol: self.names[symbol] for symbol in nested}))
        for symbol, found in self.types.items():
            holder = self.sources[found.source].function_at[found.token]
            self.names[symbol] = f"{self.names[holder]}{LOCALS}{self._own(symbol)}" if holder else self._dotted(symbol)

    def _depth(self, symbol: str) -> int:
        depth = 0
        while symbol in self._parents:
            symbol = self._parents[symbol]
            depth += 1
        return depth

    def _own(self, symbol: str) -> str:
        place = self.place(symbol)
        return place.name if place is not None else ""

    def _dotted(self, symbol: str) -> str:
        place = self.place(symbol)
        return dotted(self.name, place) if place is not None else ""

    def _apart(self, names: dict[str, str]) -> dict[str, str]:
        """Give each symbol a name of its own: by its trait where two share one, then by its line."""
        shared = Counter(names.values())
        for symbol, name in names.items():
            place = self.place(symbol)
            if shared[name] > 1 and place is not None and place.trait:
                names[symbol] = f"{name}[{place.trait.replace('.', '_').replace('|', '_')}]"
        shared = Counter(names.values())
        return {
            symbol: f"{name}@{self.definitions[symbol].line}" if shared[name] > 1 else name
            for symbol, name in names.items()
        }
