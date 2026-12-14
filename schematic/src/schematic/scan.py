from enum import StrEnum

from pydantic import BaseModel, ConfigDict, model_validator

FROZEN = ConfigDict(frozen=True, extra="forbid")


def one_package(data: object) -> object:
    """Read results written when a scan covered one package, named by `package`."""
    if isinstance(data, dict) and "package" in data:
        found = {key: value for key, value in data.items() if key != "package"}
        found["packages"] = (data["package"],)
        return found
    return data


class Language(StrEnum):
    PYTHON = "python"
    TYPESCRIPT = "typescript"
    RUST = "rust"


class CallKind(StrEnum):
    FUNCTION = "function"
    CONSTRUCTOR = "constructor"
    PROTOCOL = "protocol"
    VALUE = "value"
    UNRESOLVED = "unresolved"


class ClassKind(StrEnum):
    """What a class is, beyond a class: how Python builds it, what Angular makes of a TypeScript one, or what a
    Rust type is.

    An `interface` is a TypeScript shape of fields; one of methods that classes implement is a `protocol`. An
    `injectable` is a class the injector hands out, declared with `@Injectable` or `@Service`. A `trait` is a Rust
    trait, and `data` a Rust struct that only holds values.
    """

    PROTOCOL = "protocol"
    ENUM = "enum"
    DATACLASS = "dataclass"
    PYDANTIC = "pydantic"
    EXCEPTION = "exception"
    ABSTRACT = "abstract"
    NAMEDTUPLE = "namedtuple"
    INTERFACE = "interface"
    COMPONENT = "component"
    DIRECTIVE = "directive"
    PIPE = "pipe"
    INJECTABLE = "injectable"
    NGMODULE = "ngmodule"
    TRAIT = "trait"
    DATA = "data"


class ParamKind(StrEnum):
    POSITIONAL = "positional"
    KEYWORD = "keyword"
    VAR_POSITIONAL = "var-positional"
    VAR_KEYWORD = "var-keyword"


class TypeText(BaseModel):
    model_config = FROZEN

    text: str
    refs: tuple[str, ...]


class Param(BaseModel):
    model_config = FROZEN

    name: str
    kind: ParamKind
    type: TypeText


class AnnotationCall(BaseModel):
    model_config = FROZEN

    target: str | None
    references: tuple[str, ...]


class DecoratorUse(BaseModel):
    """A decorator; a parameter of the enclosing function appears in `args` as `⟨name⟩`."""

    model_config = FROZEN

    target: str
    receiver: str | None = None
    receiver_param: str | None = None
    args: tuple[str | None, ...] = ()
    keywords: dict[str, str] = {}
    references: tuple[str, ...] = ()


class FunctionScan(BaseModel):
    """A function or a method.

    `end` is the last line of its code, where the probe of its language tells it. `source` is the file that holds
    its code when that is not the file of its module: the template of an Angular component in a file of its own.
    """

    model_config = FROZEN

    fullname: str
    module: str
    line: int
    end: int | None = None
    source: str | None = None
    is_async: bool
    params: tuple[Param, ...]
    returns: TypeText
    annotation_calls: tuple[AnnotationCall, ...]
    decorators: tuple[DecoratorUse, ...]
    doc: str | None


class ClassScan(BaseModel):
    """A class, or a shape of data.

    `init` is what it is built with: the parameters of its constructor, what it asks an injector for, or the
    fields of a shape. `inputs` is what a template sets on a view it builds.
    """

    model_config = FROZEN

    fullname: str
    module: str
    line: int
    kinds: tuple[ClassKind, ...]
    bases: tuple[str, ...]
    methods: tuple[str, ...]
    init: tuple[Param, ...]
    inputs: tuple[Param, ...] = ()
    doc: str | None


class Receiver(BaseModel):
    model_config = FROZEN

    path: str
    type: TypeText


class Argument(BaseModel):
    """What a parameter receives at a call: a string, a named variable or function, or the caller's own parameter."""

    model_config = FROZEN

    param: str
    literal: str | None
    ref: str | None
    from_param: str | None


class ExternalCall(BaseModel):
    """A call into a library: the module that defines its target, what it sends, and what this call returns.

    `returns` is the type of the call where it stands, so a generic or `Self` return is the caller's own class.
    """

    model_config = FROZEN

    module: str
    params: tuple[Param, ...]
    returns: TypeText


class RequestScan(BaseModel):
    """A request over HTTP, as far as the source tells it.

    `⟨name⟩` stands in the path for a part that is known only where it runs, and `ANY` for such a method.
    """

    model_config = FROZEN

    method: str
    path: str

    @property
    def label(self) -> str:
        return f"{self.method} {self.path}"


class CallSite(BaseModel):
    """A call; `external` is set for a call into a library that is not part of the standard library.

    `requests` are what the call sends over HTTP: a call of an HTTP client, or of a function that sends on to one
    the path it is given, names the requests where the path is written.
    """

    model_config = FROZEN

    caller: str
    line: int
    kind: CallKind
    target: str
    receiver: Receiver | None
    arguments: tuple[Argument, ...]
    raised: bool
    external: ExternalCall | None = None
    requests: tuple[RequestScan, ...] = ()


class LibraryScan(BaseModel):
    """A library the packages call, and the installed distribution that provides it.

    `name` is what the targets of its calls start with: a top-level module of Python, or an npm package, written
    without the dots a name of one may hold (`chart-js` for `chart.js`).
    """

    model_config = FROZEN

    name: str
    distribution: str
    version: str


class Reference(BaseModel):
    """A function passed as a value: a dependency, a callback, a hand-off to a thread."""

    model_config = FROZEN

    caller: str
    line: int
    target: str
    via: str


class Binding(BaseModel):
    """A concrete class given where a Protocol is declared: the wiring that picks an implementation."""

    model_config = FROZEN

    protocol: str
    implementation: str
    site: str
    line: int


class Construction(BaseModel):
    model_config = FROZEN

    name: str
    line: int
    kind: CallKind
    target: str
    keywords: dict[str, str]
    references: tuple[str, ...]


class PageScan(BaseModel):
    """A page of a router: the component a path shows, behind the guards of its route and of the routes above it.

    `table` is the module, or the function, whose code lists the route.
    """

    model_config = FROZEN

    path: str
    component: str
    guards: tuple[str, ...]
    table: str
    line: int


class ModuleScan(BaseModel):
    model_config = FROZEN

    name: str
    path: str
    doc: str | None


class RouteScan(BaseModel):
    """A route as the function that declares it writes it: `path` is without what the function is mounted under."""

    model_config = FROZEN

    method: str
    path: str
    handler: str
    declared_in: str
    line: int


class MountScan(BaseModel):
    """The routes that the function `routes_of` declares, served under `prefix` by the function `declared_in`."""

    model_config = FROZEN

    prefix: str
    routes_of: str
    declared_in: str
    line: int


class StaticScan(BaseModel):
    """What the probe resolved in the scanned packages.

    `project` names the whole, `sources` are the package folders relative to the project root, and `languages`
    the language of each package; results written when every package was Python name none. `routes` and `mounts`
    are the routes of a framework that declares them by calls, where a scan can read them itself.
    """

    model_config = FROZEN

    project: str = ""
    packages: tuple[str, ...]
    sources: tuple[str, ...] = ()
    languages: tuple[Language, ...] = ()
    modules: tuple[ModuleScan, ...]
    classes: tuple[ClassScan, ...]
    functions: tuple[FunctionScan, ...]
    calls: tuple[CallSite, ...]
    references: tuple[Reference, ...]
    bindings: tuple[Binding, ...]
    constructions: tuple[Construction, ...]
    pages: tuple[PageScan, ...] = ()
    libraries: tuple[LibraryScan, ...] = ()
    routes: tuple[RouteScan, ...] = ()
    mounts: tuple[MountScan, ...] = ()
    type_errors: int

    _one_package = model_validator(mode="before")(one_package)

    def joined(self, other: StaticScan) -> StaticScan:
        """This scan and another as one: what a project of two languages holds, each scanned by its own probe."""
        libraries = {library.name: library for library in (*self.libraries, *other.libraries)}
        return self.model_copy(
            update={
                "packages": self.packages + other.packages,
                "modules": self.modules + other.modules,
                "classes": self.classes + other.classes,
                "functions": self.functions + other.functions,
                "calls": self.calls + other.calls,
                "references": self.references + other.references,
                "bindings": self.bindings + other.bindings,
                "constructions": self.constructions + other.constructions,
                "pages": self.pages + other.pages,
                "routes": self.routes + other.routes,
                "mounts": self.mounts + other.mounts,
                "libraries": tuple(libraries[name] for name in sorted(libraries)),
                "type_errors": self.type_errors + other.type_errors,
            }
        )

    def language_of(self, package: str) -> Language:
        """The language a package is written in."""
        if self.languages and package in self.packages:
            return self.languages[self.packages.index(package)]
        return Language.PYTHON

    def named_sources(self, language: Language) -> tuple[str, ...]:
        """The packages written in a language as a target is asked for them: each as `name=folder`."""
        names = (package for package in self.packages if self.language_of(package) is language)
        return tuple(f"{name}={folder}" for name, folder in zip(names, self.sources_of(language), strict=True))

    def sources_of(self, language: Language) -> tuple[str, ...]:
        """The folders of the packages written in a language, or their names in results that kept no folders."""
        folders = self.sources or self.packages
        return tuple(
            folder
            for package, folder in zip(self.packages, folders, strict=True)
            if self.language_of(package) is language
        )
