"""How a symbol of rust-analyzer's index reads as a place in a crate, and as a dotted name of the scan.

Written against the symbols of rust-analyzer 1.94: `events/service/get_event().` for a function of a module,
`errors/impl#[AppError][Display]fmt().` for a method, with the type and the trait of its impl as they are written.
"""

from typing import NamedTuple

from schematic.scip import Descriptor, Suffix, Symbol

IMPL = "impl"
ROOT = (Descriptor("crate", Suffix.NAMESPACE),)


class Place(NamedTuple):
    """Where a symbol stands in its crate.

    `modules` are the modules that hold it, file modules and modules written inline alike. `owner` is the type it
    is a member of: the struct of a field, the enum of a variant, the trait of a method a trait declares, the type
    an impl is for. `trait` is the trait of that impl, as written. `name` is its own name, empty for a module and
    for an impl itself; `suffix` says what the name is of. `depth` counts the names after the modules.
    """

    package: str
    version: str
    modules: tuple[str, ...]
    owner: str
    trait: str
    name: str
    suffix: Suffix
    depth: int

    @property
    def is_module(self) -> bool:
        return not self.depth

    @property
    def is_function(self) -> bool:
        return self.suffix is Suffix.METHOD

    @property
    def is_type(self) -> bool:
        """A struct, enum, trait or union itself: not a member of one, and not an impl."""
        return self.suffix is Suffix.TYPE and self.depth == 1 and bool(self.name)


def base(written: str) -> str:
    """The name of a type as an impl writes it: `Router<S>` is `Router`, `&'a mut db::Pool` is `Pool`."""
    head = written.split("<", 1)[0].rsplit("::", 1)[-1].rsplit(" ", 1)[-1]
    return "".join(char for char in head if char.isalnum() or char == "_") or "_"


def place_of(symbol: Symbol, *, root: tuple[Descriptor, ...] = ROOT) -> Place:
    """The place of a symbol; `root` is how its crate's symbols name the crate's own module."""
    found = symbol.descriptors
    if found[: len(root)] == root:
        found = found[len(root) :]
    split = next((at for at, descriptor in enumerate(found) if descriptor.suffix is not Suffix.NAMESPACE), len(found))
    modules = tuple(descriptor.name for descriptor in found[:split])
    rest = found[split:]
    owner = trait = ""
    if rest and rest[0] == Descriptor(IMPL, Suffix.TYPE) and len(rest) > 1 and rest[1].suffix is Suffix.TYPE_PARAMETER:
        owner = base(rest[1].name)
        members = rest[2:]
        if members and members[0].suffix is Suffix.TYPE_PARAMETER:
            trait = members[0].name
            members = members[1:]
        # The impl itself reads as a type without a name: what `Self` stands for.
        name, suffix = (members[-1].name, members[-1].suffix) if members else ("", Suffix.TYPE)
        return Place(symbol.package, symbol.version, modules, owner, trait, name, suffix, len(members) + 1)
    if not rest:
        return Place(symbol.package, symbol.version, modules, "", "", "", Suffix.NAMESPACE, 0)
    if len(rest) > 1 and rest[0].suffix is Suffix.TYPE:
        owner = rest[0].name
    return Place(symbol.package, symbol.version, modules, owner, "", rest[-1].name, rest[-1].suffix, len(rest))


def dotted(crate: str, place: Place) -> str:
    """The dotted name of a place: the crate, its modules, the owner if there is one, and the name."""
    return ".".join(part for part in (crate, *place.modules, place.owner, place.name) if part)


def module_name(package: str) -> str:
    """The name code calls a crate by: its package name with underscores for hyphens."""
    return package.replace("-", "_")
