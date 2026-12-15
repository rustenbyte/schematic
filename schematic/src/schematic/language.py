import sys

from pydantic import BaseModel

from schematic.scan import FROZEN, Language


class Conventions(BaseModel):
    """What the drawings need to know about a language, and nothing about how its code is scanned.

    `name` is what the language is called. `standard_library` are the top-level names that are no library; `quiet`
    are those among them whose calls a trace leaves out. `own_modules` are the file stems of a module that is its
    folder's own. `constructor` names the method a class is built by, None where building is no method.
    `interface` is what the language calls a type that others implement. `counts_errors` says whether the
    analyser reports the errors it found.
    """

    model_config = FROZEN

    name: str
    analyser: str
    standard_library: frozenset[str]
    quiet: frozenset[str]
    own_modules: frozenset[str]
    constructor: str | None
    interface: str
    counts_errors: bool


CONVENTIONS = {
    Language.PYTHON: Conventions(
        name="Python",
        analyser="mypy",
        standard_library=frozenset(sys.stdlib_module_names) | {"builtins"},
        quiet=frozenset({"builtins"}),
        own_modules=frozenset({"__init__"}),
        constructor="__init__",
        interface="Protocol",
        counts_errors=True,
    ),
    Language.TYPESCRIPT: Conventions(
        name="TypeScript",
        analyser="tsc",
        # What the probe calls the globals of the runtime; a call into an npm package is marked external.
        standard_library=frozenset({"builtins"}),
        quiet=frozenset({"builtins"}),
        own_modules=frozenset(),
        constructor="constructor",
        interface="Protocol",
        counts_errors=True,
    ),
    Language.RUST: Conventions(
        name="Rust",
        analyser="rust-analyzer",
        standard_library=frozenset({"std", "core", "alloc", "proc_macro", "test"}),
        quiet=frozenset({"core", "alloc"}),
        own_modules=frozenset({"mod", "main", "lib"}),
        constructor=None,
        interface="trait",
        counts_errors=False,
    ),
}
