"""The scan of a Rust crate, made from rust-analyzer's index of it and from its sources.

It fills the scan the drawings read for any language. What Rust has no like of stays empty: there are no
decorators and no keyword arguments. What the index does not hold stays empty too: the arguments of a call, and
the signatures of the functions of other crates.
"""

from collections import defaultdict
from typing import NamedTuple

from schematic.language import CONVENTIONS
from schematic.rust.crate import Crate, Definition, Source
from schematic.rust.lexer import Tokens
from schematic.rust.names import Place, dotted, module_name
from schematic.rust.routes import Routing
from schematic.scan import (
    Binding,
    CallKind,
    CallSite,
    ClassKind,
    ClassScan,
    ExternalCall,
    FunctionScan,
    Language,
    LibraryScan,
    ModuleScan,
    Param,
    ParamKind,
    Reference,
    StaticScan,
    TypeText,
)
from schematic.scip import LOCAL, Kind, Suffix

DATA_DERIVES = frozenset({"serde_derive", "diesel_derives"})
TYPE_KEYWORDS = frozenset({"struct", "enum", "trait", "union"})
ITEM_STARTS = frozenset({"}", ";", "]", "{", "unsafe"})
NO_TYPE = TypeText(text="", refs=())
STANDARD_LIBRARY = CONVENTIONS[Language.RUST].standard_library


class Shape(NamedTuple):
    """The tokens of a function's signature: the parentheses of its parameters, and the brace of its body."""

    opener: int
    closer: int
    body: int | None


class Use(NamedTuple):
    """A name where code uses it: the symbol it resolves to, and the function or module whose code it is."""

    source: Source
    token: int
    symbol: str
    caller: str
    in_function: bool

    @property
    def tokens(self) -> Tokens:
        return self.source.tokens

    @property
    def line(self) -> int:
        return self.source.tokens[self.token].line + 1

    @property
    def called(self) -> bool:
        return self.source.tokens.called(self.token) is not None


class Reading:
    """Reads one crate into a scan.

    A struct is a part when it has methods of its own and is no record: one that derives serde's or Diesel's
    traits, or has no inherent method, is data, as an enum is. A type that a macro makes from its own notation,
    as Diesel's `table!` does, is no class of the scan, though code that names it still names its module.

    A function that names a data type in its body is read as building it; a struct that is a part is built where
    it is written out, as `Name { .. }` or `Name(..)`.
    """

    def __init__(self, crate: Crate) -> None:
        self._crate = crate
        self._shapes = {symbol: self._shape(found) for symbol, found in crate.functions.items()}
        self._written = {symbol: found for symbol, found in crate.types.items() if self._is_written(found)}
        self._raw_types = {self._raw(symbol): crate.names[symbol] for symbol in crate.types}
        self._methods: dict[str, list[str]] = defaultdict(list)
        self._inherent: set[str] = set()
        for symbol in crate.functions:
            owner = crate.names[symbol].rpartition(".")[0]
            place = crate.place(symbol)
            self._methods[owner].append(crate.names[symbol])
            if place is not None and place.owner and not place.trait and crate.kind(symbol) != Kind.TRAIT_METHOD:
                self._inherent.add(owner)
        self._behaving: set[str] = set()
        self._traits: set[str] = set()
        self._calls: list[CallSite] = []
        self._references: list[Reference] = []
        self._libraries: dict[str, LibraryScan] = {}
        self._named: set[tuple[str, str]] = set()
        self._routing = Routing(crate=crate)

    def scan(self) -> StaticScan:
        classes = self._classes()
        self._behaving = {found.fullname for found in classes if not found.kinds}
        self._traits = {found.fullname for found in classes if ClassKind.TRAIT in found.kinds}
        for source in self._crate.sources:
            self._walk(source)
            self._unresolved(source)
        return StaticScan(
            packages=(self._crate.name,),
            languages=(Language.RUST,),
            modules=self._modules(),
            classes=classes,
            functions=self._functions(),
            calls=tuple(self._calls),
            references=tuple(self._references),
            bindings=self._bindings(),
            constructions=(),
            libraries=tuple(sorted(self._libraries.values(), key=lambda library: library.name)),
            routes=tuple(self._routing.routes),
            mounts=tuple(self._routing.mounts),
            type_errors=0,
        )

    def _modules(self) -> tuple[ModuleScan, ...]:
        docs: dict[str, str | None] = {}
        for symbol, found in self._crate.information.items():
            place = self._crate.place(symbol)
            if found.kind == Kind.MODULE and place is not None and self._crate.internal(place):
                docs[dotted(self._crate.name, place)] = doc_of(found.documentation)
        modules: dict[str, ModuleScan] = {}
        for source in self._crate.sources:
            name = self._crate.modules[source.path]
            modules.setdefault(name, ModuleScan(name=name, path=str(source.file), doc=docs.get(name)))
        return tuple(modules[name] for name in sorted(modules))

    def _functions(self) -> tuple[FunctionScan, ...]:
        found = []
        for symbol, definition in self._crate.functions.items():
            name = self._crate.names[symbol]
            params, returns = self._signature(symbol, definition)
            tokens = self._crate.sources[definition.source].tokens
            before = {tokens[number].text for number in range(max(definition.token - 4, 0), definition.token)}
            found.append(
                FunctionScan(
                    fullname=name,
                    module=self._crate.module_of(name),
                    line=definition.line,
                    end=tokens[definition.end - 1].line + 1 if definition.end > definition.first else None,
                    is_async="async" in before,
                    params=params,
                    returns=returns,
                    annotation_calls=(),
                    decorators=(),
                    doc=doc_of(self._crate.information[symbol].documentation),
                )
            )
        return tuple(sorted(found, key=lambda function: (function.module, function.line, function.fullname)))

    def _shape(self, found: Definition) -> Shape | None:
        tokens = self._crate.sources[found.source].tokens
        opener = found.token + 1
        if tokens.has(opener, "<"):
            opener = tokens.past_angles(opener)
        closer = tokens.partner(opener) if tokens.has(opener, "(") else None
        if closer is None:
            return None
        return Shape(opener, closer, tokens.find(closer + 1, found.end - 1, "{", angles=False))

    def _signature(self, symbol: str, found: Definition) -> tuple[tuple[Param, ...], TypeText]:
        shape = self._shapes[symbol]
        if shape is None:
            return (), NO_TYPE
        source = self._crate.sources[found.source]
        tokens = source.tokens
        params = []
        for first, last in tokens.split(shape.opener + 1, shape.closer - 1, angles=True):
            colon = tokens.find(first, last, ":", angles=True)
            names = range(first, last + 1 if colon is None else colon)
            # The receiver, `&mut self`, is no parameter of a call.
            if colon is not None and not any(tokens.has(number, "self") for number in names):
                name = tokens.text(first, colon - 1).removeprefix("mut ")
                params.append(Param(name=name, kind=ParamKind.POSITIONAL, type=self._type(source, colon + 1, last)))
        if not tokens.has(shape.closer + 1, "->"):
            return tuple(params), NO_TYPE
        stop = (found.end if shape.body is None else shape.body) - 1
        if tokens.has(stop, ";"):
            stop -= 1
        where = tokens.find(shape.closer + 1, stop, "where", angles=True)
        return tuple(params), self._type(source, shape.closer + 2, stop if where is None else where - 1)

    def _type(self, source: Source, first: int, last: int) -> TypeText:
        """A type as it is written, with the types of the crate that it names."""
        refs = [
            name
            for token in range(first, last + 1)
            for occurrence in source.found.get(token, ())
            if (name := self._crate.type_name(occurrence.symbol)) is not None
        ]
        return TypeText(text=source.tokens.text(first, last), refs=tuple(dict.fromkeys(refs)))

    def _is_written(self, found: Definition) -> bool:
        """Whether a type is written as one: after its keyword, not made by a macro from other notation."""
        tokens = self._crate.sources[found.source].tokens
        return found.token > 0 and tokens[found.token - 1].text in TYPE_KEYWORDS

    def _raw(self, symbol: str) -> str:
        place = self._crate.place(symbol)
        return dotted(self._crate.name, place) if place is not None else ""

    def _classes(self) -> tuple[ClassScan, ...]:
        fields = self._fields()
        found = []
        for symbol, definition in self._written.items():
            name = self._crate.names[symbol]
            found.append(
                ClassScan(
                    fullname=name,
                    module=self._crate.module_of(name),
                    line=definition.line,
                    kinds=self._kinds(symbol, definition),
                    bases=(),
                    methods=tuple(sorted(self._methods.get(name, ()))),
                    init=tuple(fields.get(name, ())),
                    doc=doc_of(self._crate.information[symbol].documentation),
                )
            )
        return tuple(sorted(found, key=lambda made: (made.module, made.line, made.fullname)))

    def _kinds(self, symbol: str, found: Definition) -> tuple[ClassKind, ...]:
        kind = self._crate.kind(symbol)
        if kind == Kind.ENUM:
            return (ClassKind.ENUM,)
        if kind == Kind.TRAIT:
            return (ClassKind.TRAIT,)
        record = self._crate.names[symbol] not in self._inherent or self._derives_data(found)
        return (ClassKind.DATA,) if record else ()

    def _derives_data(self, found: Definition) -> bool:
        """Whether a struct derives a trait of serde or Diesel: it is then a record that is sent or stored."""
        source = self._crate.sources[found.source]
        for token in range(found.first, found.token):
            for occurrence in source.found.get(token, ()):
                place = self._crate.place(occurrence.symbol)
                if place is not None and place.package in DATA_DERIVES and place.suffix is Suffix.META:
                    return True
        return False

    def _fields(self) -> dict[str, list[Param]]:
        """The named fields of each struct, in the order written, as the parameters it is built with."""
        found: dict[str, list[tuple[int, Param]]] = defaultdict(list)
        for symbol, definition in self._crate.definitions.items():
            place = self._crate.place(symbol)
            if self._crate.kind(symbol) != Kind.FIELD or place is None or place.depth != 2:
                continue
            owner = self._raw_types.get(".".join((self._crate.name, *place.modules, place.owner)))
            source = self._crate.sources[definition.source]
            tokens = source.tokens
            closer = tokens.partner(tokens.holder(definition.token))
            if owner is None or closer is None or not tokens.has(definition.token + 1, ":"):
                continue
            stretches = tokens.split(definition.token + 2, closer - 1, angles=True)
            if stretches:
                field = Param(name=place.name, kind=ParamKind.KEYWORD, type=self._type(source, *stretches[0]))
                found[owner].append((definition.token, field))
        return {
            owner: [field for _, field in sorted(fields, key=lambda item: item[0])] for owner, fields in found.items()
        }

    def _walk(self, source: Source) -> None:
        """Read every name the index resolved in a source file as a call, a mention, or the building of a type."""
        tokens = source.tokens
        module = self._crate.modules[source.path]
        for token in sorted(source.found):
            occurrences = source.found[token]
            if tokens.in_use(token) or not tokens.is_name(token) or any(found.defines for found in occurrences):
                continue
            function = source.function_at[token]
            # The index resolves names in code a `cfg` switched off, as tests are, but defines no function there.
            if (function and not self._in_body(function, token)) or (not function and tokens.gated(token)):
                continue
            caller = self._crate.names[function] if function else module
            for occurrence in occurrences:
                self._use(Use(source, token, occurrence.symbol, caller, bool(function)))

    def _in_body(self, function: str, token: int) -> bool:
        shape = self._shapes.get(function)
        return shape is not None and shape.body is not None and token > shape.body

    def _use(self, use: Use) -> None:
        if use.symbol.startswith(LOCAL):
            if use.called and use.in_function:
                self._call(use, CallKind.VALUE, use.tokens[use.token].text)
            return
        place = self._crate.place(use.symbol)
        if place is None:
            return
        if not self._crate.internal(place):
            if place.is_function and use.called:
                self._library_call(use, place)
            return
        function = self._crate.function_name(use.symbol)
        if function is None:
            self._build(use, place)
        elif use.called:
            # A call of a method as a trait declares it reaches whichever type implements the trait.
            declared = function.rpartition(".")[0] in self._traits
            self._call(use, CallKind.PROTOCOL if declared else CallKind.FUNCTION, function)
        else:
            self._references.append(
                Reference(caller=use.caller, line=use.line, target=function, via=self._receiver(use))
            )

    def _call(self, use: Use, kind: CallKind, target: str, external: ExternalCall | None = None) -> None:
        self._calls.append(
            CallSite(
                caller=use.caller,
                line=use.line,
                kind=kind,
                target=target,
                receiver=None,
                arguments=(),
                raised=False,
                external=external,
            )
        )

    def _library_call(self, use: Use, place: Place) -> None:
        """A call into another crate; the standard library's crates are no libraries, and are not listed."""
        library = module_name(place.package)
        target = dotted(library, place)
        if library in STANDARD_LIBRARY:
            self._call(use, CallKind.FUNCTION, target)
            return
        module = ".".join((library, *place.modules))
        self._call(use, CallKind.FUNCTION, target, ExternalCall(module=module, params=(), returns=NO_TYPE))
        self._libraries.setdefault(
            library, LibraryScan(name=library, distribution=place.package, version=place.version)
        )
        self._routing.declare(use.source, use.token, target, use.caller)

    def _build(self, use: Use, place: Place) -> None:
        """Read a type named in a function's body as built there: a part only where it is written out."""
        built = self._class_of(use.symbol, place)
        if built is None or built in self._traits or not use.in_function:
            return
        if built in self._behaving:
            if not (use.called or use.tokens.has(use.token + 1, "{")):
                return
        elif (use.caller, built) in self._named:
            return
        self._named.add((use.caller, built))
        self._call(use, CallKind.CONSTRUCTOR, built)

    def _class_of(self, symbol: str, place: Place) -> str | None:
        """The type a symbol stands for: the type itself, or the enum of a variant."""
        name = self._crate.type_name(symbol)
        if name is not None or self._crate.kind(symbol) != Kind.ENUM_MEMBER or not place.owner:
            return name
        raw = ".".join((self._crate.name, *place.modules, place.owner))
        return self._raw_types.get(raw, raw)

    def _receiver(self, use: Use) -> str:
        """The function a mentioned function is handed to, as `put` is in `put(handlers::save)`."""
        receiver = use.tokens.receiver(use.token)
        if receiver is None:
            return ""
        for occurrence in use.source.found.get(receiver, ()):
            name = self._crate.function_name(occurrence.symbol) or self._crate.library_name(occurrence.symbol)
            if name is not None:
                return name
        return use.tokens[receiver].text

    def _unresolved(self, source: Source) -> None:
        """Count the calls the index has nothing for: the analyser could not tell what they reach."""
        tokens = source.tokens
        for token in range(len(tokens)):
            function = source.function_at[token]
            if not function or token in source.found or not tokens.is_name(token) or tokens.called(token) is None:
                continue
            if tokens.in_attribute(token) or tokens.gated(token) or tokens.has(token - 1, "fn"):
                continue
            if self._in_body(function, token):
                use = Use(source, token, "", self._crate.names[function], in_function=True)
                self._call(use, CallKind.UNRESOLVED, tokens[token].text)

    def _bindings(self) -> tuple[Binding, ...]:
        """The impls of a trait for a type of the crate: what binds the type to the trait."""
        found = []
        for source in self._crate.sources:
            tokens = source.tokens
            for token in range(len(tokens)):
                starts_item = token == 0 or tokens[token - 1].text in ITEM_STARTS
                if tokens[token].text == "impl" and starts_item and not tokens.in_attribute(token):
                    binding = self._binding(source, token)
                    if binding is not None:
                        found.append(binding)
        return tuple(found)

    def _binding(self, source: Source, impl: int) -> Binding | None:
        tokens = source.tokens
        start = tokens.past_angles(impl + 1) if tokens.has(impl + 1, "<") else impl + 1
        brace = tokens.find(start, len(tokens) - 1, "{", angles=False)
        split = tokens.find(start, brace - 1, "for", angles=True) if brace is not None else None
        if brace is None or split is None:
            return None
        generics = tokens.find(start, split - 1, "<", angles=False)
        protocol = self._trait_at(source, (split if generics is None else generics) - 1)
        implementation = next(
            (
                name
                for token in range(split + 1, brace)
                for occurrence in source.found.get(token, ())
                if (name := self._crate.type_name(occurrence.symbol)) is not None
            ),
            None,
        )
        if protocol is None or implementation is None:
            return None
        return Binding(
            protocol=protocol,
            implementation=implementation,
            site=self._crate.modules[source.path],
            line=tokens[impl].line + 1,
        )

    def _trait_at(self, source: Source, token: int) -> str | None:
        """The trait a token names, of this crate or another."""
        for occurrence in source.found.get(token, ()):
            place = self._crate.place(occurrence.symbol)
            if place is None or not place.is_type:
                continue
            name = self._crate.type_name(occurrence.symbol) or self._crate.library_name(occurrence.symbol)
            if name is not None:
                return name
        return None


def doc_of(documentation: tuple[str, ...]) -> str | None:
    return "\n".join(documentation).strip() or None
