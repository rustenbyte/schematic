import json
import os
import re
import shutil
import subprocess
import tomllib
from collections.abc import Callable, Iterable, Sequence
from functools import reduce
from importlib.resources import as_file, files
from pathlib import Path
from typing import NamedTuple

from schematic.errors import MissingResultError, ProbeFailedError, TargetError
from schematic.recording import Recording
from schematic.revision import Repository, Revision
from schematic.rust.target import MANIFEST, crate_name, is_crate, package_name, read_crate
from schematic.scan import Language, StaticScan

INTERPRETERS = (Path(".venv/bin/python"), Path(".venv/Scripts/python.exe"))
PYPROJECT = "pyproject.toml"
ANGULAR = "angular.json"
# What says a folder holds TypeScript, where no Angular workspace names it.
TYPESCRIPT_MARKS = ("tsconfig.json", "package.json")
TSCONFIG = "tsconfig.json"
# The settings TypeScript is built with, which stand in the folders above its sources.
SETTINGS = re.compile(r"(angular|package|tsconfig[\w.-]*)\.json")
# The probe that scans the packages of each language.
PROBES = {Language.PYTHON: "static_scan.py", Language.TYPESCRIPT: "typescript_scan.mjs"}
# What says a folder is where the Playwright tests of a frontend are run from.
PLAYWRIGHT_CONFIG = re.compile(r"playwright\.config\.[cm]?[jt]s")
# The folders a package is not looked for in, beside the hidden ones: what is installed or built.
NOT_SOURCES = frozenset({"node_modules", "venv", "site-packages", "__pycache__", "build", "dist", "target"})


class Package(NamedTuple):
    """A package of the project: the name its code goes by, the folder that holds it, and its language."""

    name: str
    directory: Path
    language: Language

    @classmethod
    def python(cls, directory: Path) -> Package:
        """A Python package, which goes by the name of its folder, as it is imported."""
        return cls(name=directory.name, directory=directory, language=Language.PYTHON)

    @classmethod
    def typescript(cls, name: str, directory: Path) -> Package:
        """A TypeScript package: the sources in a folder, by the name of their project, written as one word."""
        return cls(name=re.sub(r"[^\w-]+", "-", name).strip("-"), directory=directory, language=Language.TYPESCRIPT)

    @classmethod
    def rust(cls, directory: Path) -> Package:
        """A Rust crate: the folder of its manifest, by the name its code goes by."""
        return cls(name=package_name(directory), directory=directory, language=Language.RUST)


class Target:
    """The project under analysis, scanned by what it is built with itself.

    The probes for Python run in the project's own interpreter, so they see its types and its tests. The probe for
    TypeScript runs in Node with the `typescript` of the project's own `node_modules`. A Rust crate is indexed by
    the rust-analyzer of its own toolchain, which builds what it needs in `work`; `analyser` is the command that
    runs it, where that is not the toolchain's.
    """

    def __init__(
        self,
        *,
        root: Path,
        packages: Sequence[Package],
        interpreter: Path | None,
        node: Path | None = None,
        project: str = "",
        installed: Path | None = None,
        work: Path | None = None,
        analyser: Sequence[str] = (),
    ) -> None:
        self.root = root
        self.packages = tuple(packages)
        crates = self.of(Language.RUST)
        if len(crates) > 1:
            names = ", ".join(crate.name for crate in crates)
            raise TargetError(f"several crates to scan ({names}): a crate is scanned as the only one of a project")
        self.interpreter = interpreter
        self.node = node
        # A crate alone is the project, by the name of its package.
        alone = crates == self.packages and len(crates) == 1
        self.project = project or (crate_name(crates[0].directory) if alone else project_name(root))
        # For an export of the sources: the root of the working tree, whose `node_modules` it is scanned against.
        self.installed = installed
        self.work = work
        self.analyser = tuple(analyser)

    @classmethod
    def at(
        cls, root: Path, *, packages: Sequence[str] = (), work: Path | None = None, analyser: Sequence[str] = ()
    ) -> Target:
        """The project at `root`, with the packages named.

        A package is named as `name`, as a folder such as `server/api`, or as `name=folder` to give a TypeScript
        folder a name of its own. A folder with an `angular.json` names every project of that workspace, and one
        with a `Cargo.toml` is a Rust crate.
        """
        # Not resolve(): that turns a mapped drive into its UNC share, and Python names the files it runs by the drive.
        root = Path(os.path.abspath(root))  # noqa: PTH100
        found = tuple(package for name in packages for package in packages_named(root, name)) or project_packages(root)
        names = [package.name for package in found]
        if len(set(names)) < len(names):
            raise TargetError(f"two packages have one name: {', '.join(sorted(names))}")
        languages = {package.language for package in found}
        interpreter = next((root / path for path in INTERPRETERS if (root / path).is_file()), None)
        if Language.PYTHON in languages and interpreter is None:
            raise TargetError(f"no virtual environment in {root / '.venv'}")
        node = shutil.which("node")
        if Language.TYPESCRIPT in languages and node is None:
            raise TargetError("TypeScript is scanned with Node.js, and there is no `node` on the PATH")
        return cls(
            root=root,
            packages=found,
            interpreter=interpreter,
            node=Path(node) if node else None,
            work=work,
            analyser=analyser,
        )

    @property
    def sources(self) -> tuple[str, ...]:
        """The package folders, relative to the project root."""
        return tuple(package.directory.relative_to(self.root).as_posix() for package in self.packages)

    def of(self, language: Language) -> tuple[Package, ...]:
        """The packages written in a language."""
        return tuple(package for package in self.packages if package.language is language)

    def scan(self, *, output: Path) -> StaticScan:
        """Scan the packages of each language with its probe, and keep what they found as one scan."""
        found: StaticScan | None = None
        for language in Language:
            if self.of(language):
                scanned = self._crate() if language is Language.RUST else self._probed(language, output)
                found = scanned if found is None else found.joined(scanned)
        if found is None:
            raise TargetError(f"no package to scan in {self.root}")
        scan = found.model_copy(
            update={
                "project": self.project,
                "packages": tuple(package.name for package in self.packages),
                "sources": self.sources,
                "languages": tuple(package.language for package in self.packages),
            }
        )
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(scan.model_dump_json(), encoding="utf-8")
        return scan

    def _probed(self, language: Language, output: Path) -> StaticScan:
        """What the probe of a language found in its packages, from the file it wrote beside the scan."""
        part = output.with_name(f"{output.stem}.{language.value}{output.suffix}")
        self._run(language, part)
        scanned = StaticScan.model_validate_json(part.read_bytes())
        part.unlink()
        return scanned

    def _crate(self) -> StaticScan:
        """What the analyser of the crate found in it."""
        (crate,) = self.of(Language.RUST)
        if self.work is None:
            raise TargetError(f"{crate.name} is a Rust crate, and no folder is given for its analyser to build in")
        return read_crate(crate.directory, work=self.work, analyser=self.analyser)

    def scan_revision(self, revision: Revision, *, results: Results) -> StaticScan:
        """Scan the packages as they were at a revision, from an export of their files.

        The export holds the sources and the settings they are built with. What is installed is that of the
        working tree: its interpreter for Python, its `node_modules` for TypeScript. What the analyser of a crate
        built for the working tree it uses again.
        """
        repository = Repository(root=self.root)
        tree = results.export_dir(revision)
        wanted = ["pyproject.toml", *self.sources, *self._settings(repository, revision)]
        listed = results.export_list(revision)
        if not listed.is_file() or json.loads(listed.read_text(encoding="utf-8")) != wanted:
            # An export made before all of this was asked of it is made again.
            shutil.rmtree(tree, ignore_errors=True)
            repository.export(revision, tuple(wanted), into=tree)
            listed.write_text(json.dumps(wanted), encoding="utf-8")
        exported = Target(
            root=tree,
            packages=tuple(
                Package(name=package.name, directory=tree / source, language=package.language)
                for package, source in zip(self.packages, self.sources, strict=True)
            ),
            interpreter=self.interpreter,
            node=self.node,
            project=self.project,
            installed=self.root,
            work=self.work,
            analyser=self.analyser,
        )
        scan = exported.scan(output=results.revision_scan_file(revision.sha))
        results.revision_file(revision.sha).write_text(revision.model_dump_json(), encoding="utf-8")
        return scan

    def _settings(self, repository: Repository, revision: Revision) -> tuple[str, ...]:
        """The settings the TypeScript packages were built with at a revision, from the folders above each."""
        found: dict[str, None] = {}
        for package in self.of(Language.TYPESCRIPT):
            for folder in package.directory.relative_to(self.root).parents:
                for name in repository.files(revision, folder.as_posix()):
                    if SETTINGS.fullmatch(name):
                        found[(folder / name).as_posix()] = None
        return tuple(found)

    def record(self, pytest_args: tuple[str, ...], *, output: Path) -> Recording:
        """Run the tests of the Python packages with pytest, and keep the path each one took."""
        self._python("flow_recorder.py", output, *pytest_args)
        return Recording.model_validate_json(output.read_bytes())

    def record_browser(self, playwright_args: tuple[str, ...], *, scan: Path, output: Path) -> Recording:
        """Run the Playwright tests of the frontend, and keep the path each one took in the browser.

        `scan` is the file of the scan whose functions the paths are told in. The tests run with the workspace's
        own Playwright, from the folder that holds its configuration.
        """
        if self.node is None:
            raise TargetError("the browser is recorded with Node.js, and there is no `node` on the PATH")
        arguments = (str(output), str(scan), str(self.root), *playwright_args)
        self._probe(
            "browser_recorder.mjs",
            output,
            lambda script: [str(self.node), script, *arguments],
            folder=self.playwright_folder(),
        )
        return Recording.model_validate_json(output.read_bytes())

    def playwright_folder(self) -> Path:
        """The folder the Playwright tests are run from: the nearest one that holds the sources of a frontend."""
        for package in self.of(Language.TYPESCRIPT):
            for folder in (package.directory, *package.directory.parents):
                if any(PLAYWRIGHT_CONFIG.fullmatch(found.name) for found in folder.iterdir()):
                    return folder
                if folder == self.root:
                    break
        raise TargetError(
            f"no playwright.config at or above the TypeScript sources in {self.root}: "
            "`record --browser` runs the Playwright tests of the frontend"
        )

    def _run(self, language: Language, output: Path) -> None:
        if language is Language.PYTHON:
            self._python(PROBES[language], output)
        else:
            self._node(PROBES[language], output)

    def _python(self, probe: str, output: Path, *arguments: str) -> None:
        if self.interpreter is None:
            raise TargetError(f"no virtual environment in {self.root / '.venv'}")
        folders = os.pathsep.join(str(package.directory) for package in self.of(Language.PYTHON))
        # -I keeps the target's PYTHONPATH and user site out; -B keeps .pyc files out of its tree.
        self._probe(
            probe, output, lambda script: [str(self.interpreter), "-I", "-B", script, folders, str(output), *arguments]
        )

    def _node(self, probe: str, output: Path) -> None:
        if self.node is None:
            raise TargetError("TypeScript is scanned with Node.js, and there is no `node` on the PATH")
        named = [f"{package.name}={package.directory}" for package in self.of(Language.TYPESCRIPT)]
        if self.installed is not None:
            for package in self.of(Language.TYPESCRIPT):
                folder = self.installed / package.directory.relative_to(self.root)
                named.extend(("--installed", f"{package.name}={folder}"))
        self._probe(probe, output, lambda script: [str(self.node), script, str(output), *named])

    def _probe(
        self, probe: str, output: Path, command: Callable[[str], list[str]], *, folder: Path | None = None
    ) -> None:
        output.parent.mkdir(parents=True, exist_ok=True)
        # The whole folder of probes is there to run from: a probe may load another, as the recorder of the browser.
        with as_file(files("schematic.probes")) as probes:
            finished = subprocess.run(command(str(probes / probe)), cwd=folder or self.root, check=False)
        if finished.returncode != 0:
            raise ProbeFailedError(f"{probe} stopped with exit code {finished.returncode} in {folder or self.root}")


def is_package(path: Path) -> bool:
    """A regular package, or a namespace package: a folder without `__init__.py` that holds Python modules."""
    if (path / "__init__.py").is_file():
        return True
    return path.is_dir() and next(path.rglob("*.py"), None) is not None


def python_packages(root: Path) -> tuple[Package, ...]:
    """The Python packages that the `pyproject.toml` at the root builds.

    They are the package folders it gives its build backend, else the package by the project's name: in a folder it
    gives as the one that holds its packages, in `src`, at the root, or else in a folder one or two below the root.
    """
    settings = pyproject(root)
    declared = tuple(folder for folder in declared_packages(root, settings) if is_package(folder))
    if declared:
        return tuple(Package.python(folder) for folder in declared)
    name = module_name(root, settings)
    for folder in (*source_roots(root, settings), root / "src", root):
        if is_package(folder / name):
            return (Package.python(folder / name),)
    below = packages_below(root, name)
    if len(below) > 1:
        folders = ", ".join(folder.relative_to(root).as_posix() for folder in below)
        raise TargetError(f"several packages {name!r} in {root}: name the folder of one with --package ({folders})")
    if not below:
        raise TargetError(f"no package {name!r} in {root} or a folder below it: name its folder with --package")
    return (Package.python(below[0]),)


def pyproject(root: Path) -> dict[str, object]:
    file = root / PYPROJECT
    if not file.is_file():
        raise TargetError(f"no pyproject.toml in {root}: name the package with --package")
    return tomllib.loads(file.read_text(encoding="utf-8"))


def setting(settings: dict[str, object], *keys: str) -> object:
    """A setting of a `pyproject.toml` by the keys of its tables, or None where one of them is missing."""
    found: object = settings
    for key in keys:
        found = found.get(key) if isinstance(found, dict) else None
    return found


def strings(value: object) -> tuple[str, ...]:
    """A setting that is a string or a list of strings, as strings."""
    if isinstance(value, str):
        return (value,)
    return tuple(item for item in value if isinstance(item, str)) if isinstance(value, list) else ()


def folders_in(root: Path, named: Iterable[str]) -> tuple[Path, ...]:
    """The folders named relative to the root, once each, without those outside it."""
    found = (Path(os.path.normpath(root / folder)) for folder in named)
    return tuple(dict.fromkeys(folder for folder in found if folder.is_relative_to(root)))


def declared_packages(root: Path, settings: dict[str, object]) -> tuple[Path, ...]:
    """The package folders a `pyproject.toml` gives its build backend: hatch's `packages`, and poetry's."""
    named = [
        *strings(setting(settings, "tool", "hatch", "build", "targets", "wheel", "packages")),
        *strings(setting(settings, "tool", "hatch", "build", "packages")),
    ]
    poetry = setting(settings, "tool", "poetry", "packages")
    for entry in poetry if isinstance(poetry, list) else ():
        include = entry.get("include") if isinstance(entry, dict) else None
        source = entry.get("from", ".") if isinstance(entry, dict) else None
        if isinstance(include, str) and isinstance(source, str):
            named.append(f"{source}/{include}")
    return tuple(folder for folder in folders_in(root, named) if folder != root)


def source_roots(root: Path, settings: dict[str, object]) -> tuple[Path, ...]:
    """The folders a `pyproject.toml` gives its build backend as the ones that hold its packages."""
    package_dir = setting(settings, "tool", "setuptools", "package-dir")
    return folders_in(
        root,
        (
            *strings(package_dir.get("") if isinstance(package_dir, dict) else None),
            *strings(setting(settings, "tool", "setuptools", "packages", "find", "where")),
            *strings(setting(settings, "tool", "uv", "build-backend", "module-root")),
            *strings(setting(settings, "tool", "pdm", "build", "package-dir")),
            *strings(setting(settings, "tool", "maturin", "python-source")),
        ),
    )


def module_name(root: Path, settings: dict[str, object]) -> str:
    """The name the project's package is imported by: the one uv's build backend is given, else the project's."""
    module = setting(settings, "tool", "uv", "build-backend", "module-name")
    if isinstance(module, str):
        return module
    name = setting(settings, "project", "name")
    if not isinstance(name, str):
        raise TargetError(f"{root / PYPROJECT} names no project: name the package with --package")
    # A name may hold a dash, which a module's cannot: `my-app` is imported as `my_app`.
    return name.replace("-", "_")


def packages_below(root: Path, name: str) -> tuple[Path, ...]:
    """The packages by this name one or two folders below the root, outside what is hidden, installed or built."""
    found: list[Path] = []
    for folder in source_folders(root):
        found.extend(inner / name for inner in (folder, *source_folders(folder)) if is_package(inner / name))
    return tuple(sorted(found))


def source_folders(folder: Path) -> tuple[Path, ...]:
    """The folders right below a folder that may hold sources: not the hidden ones, nor what is installed or built."""
    return tuple(
        sorted(
            found
            for found in folder.iterdir()
            if found.is_dir() and not found.name.startswith(".") and found.name not in NOT_SOURCES
        )
    )


def angular_packages(workspace: Path) -> tuple[Package, ...]:
    """The projects of an Angular workspace, each by its name, with the folder of its sources."""
    projects = json.loads((workspace / ANGULAR).read_text(encoding="utf-8")).get("projects", {})
    found = []
    for name, project in projects.items():
        folder = project.get("sourceRoot") or f"{project.get('root', '')}/src".lstrip("/")
        directory = Path(os.path.normpath(workspace / folder))
        if directory.is_dir():
            found.append(Package.typescript(name, directory))
    return tuple(found)


def has_typescript(path: Path) -> bool:
    """Whether a folder holds TypeScript of its own, beside what is installed into it."""
    return any("node_modules" not in found.parts for found in path.rglob("*.ts"))


def packages_in(root: Path, directory: Path) -> tuple[Package, ...]:
    """The packages a folder is: a Python package, a Rust crate, the projects of an Angular workspace, or TypeScript."""
    # A crate is told before anything walks the folder: what it builds into it can be large.
    marked = Package.python(directory) if (directory / "__init__.py").is_file() else None
    if marked is not None or is_crate(directory):
        return (marked or Package.rust(directory),)
    if (directory / ANGULAR).is_file():
        return angular_packages(directory)
    # The folder of an Angular project's sources goes by the name of its project.
    for above in directory.parents:
        if (above / ANGULAR).is_file():
            return tuple(package for package in angular_packages(above) if package.directory == directory)
        if above == root:
            break
    if any((directory / mark).is_file() for mark in TYPESCRIPT_MARKS):
        return (Package.typescript(directory.name, directory),)
    if is_package(directory):
        return (Package.python(directory),)
    return (Package.typescript(directory.name, directory),) if has_typescript(directory) else ()


def packages_named(root: Path, named: str) -> tuple[Package, ...]:
    """The packages an argument names: `name`, a folder, or `name=folder` for TypeScript that goes by another name."""
    name, _, folder = named.rpartition("=")
    if name:
        directory = Path(os.path.normpath(root / folder))
        if not directory.is_dir():
            raise TargetError(f"no folder {folder!r} in {root}")
        if (directory / "__init__.py").is_file() or is_crate(directory) or not has_typescript(directory):
            raise TargetError(f"only TypeScript is named apart from its folder, and {directory} holds none")
        return (Package.typescript(name, directory),)
    for directory in (root / "src" / folder, root / folder):
        if directory.is_dir() and (found := packages_in(root, Path(os.path.normpath(directory)))):
            return found
    raise TargetError(f"no package {folder!r} in {root} or {root / 'src'}")


def project_packages(root: Path) -> tuple[Package, ...]:
    """The packages of a project that names none.

    A `pyproject.toml` at the root names the Python packages (see `python_packages`); without one, a crate at the
    root or the one crate a folder below it is the backend. Either is scanned with the Angular projects at the root
    and a folder below: the backend and its frontends, as one system. Without a crate either, the Angular projects at
    the root are the project, else the TypeScript a folder below it: a server and its frontend, each in a folder.
    """
    angular = angular_packages(root) if (root / ANGULAR).is_file() else ()
    if not (root / PYPROJECT).is_file():
        crate = project_crate(root)
        if crate is not None:
            return (crate, *angular, *angular_below(root))
        if angular:
            return angular
        if typescript := typescript_below(root):
            return typescript
    return (*python_packages(root), *angular, *angular_below(root))


def angular_below(root: Path) -> tuple[Package, ...]:
    """The projects of the Angular workspaces a folder below the root."""
    return tuple(package for workspace in folders_below(root, ANGULAR) for package in angular_packages(workspace))


def typescript_below(root: Path) -> tuple[Package, ...]:
    """The TypeScript projects a folder below the root, in the order of their folders.

    A folder with an `angular.json` is the projects of that workspace; one with a `tsconfig.json` is a project by
    the folder's name, read from its `src` when its sources are kept there.
    """
    found: list[Package] = []
    for folder in sorted({*folders_below(root, ANGULAR), *folders_below(root, TSCONFIG)}):
        if (folder / ANGULAR).is_file():
            found.extend(angular_packages(folder))
        elif folder.name != "node_modules" and not is_crate(folder) and not (folder / "__init__.py").is_file():
            sources = folder / "src"
            found.append(Package.typescript(folder.name, sources if has_typescript(sources) else folder))
    return tuple(found)


def project_crate(root: Path) -> Package | None:
    """The crate of a project: the one at its root, else the only one a folder below it."""
    if is_crate(root):
        return Package.rust(root)
    below = folders_below(root, MANIFEST)
    if len(below) > 1:
        names = ", ".join(found.name for found in below)
        raise TargetError(f"several crates in {root}: name one with --package ({names})")
    return Package.rust(below[0]) if below else None


def folders_below(root: Path, mark: str) -> tuple[Path, ...]:
    """The folders right below the root that hold a file of this name, without the hidden ones."""
    return tuple(sorted(found.parent for found in root.glob(f"*/{mark}") if not found.parent.name.startswith(".")))


def project_name(root: Path) -> str:
    """The project's name from its pyproject.toml, else its folder's name."""
    pyproject = root / "pyproject.toml"
    if pyproject.is_file():
        name = tomllib.loads(pyproject.read_text(encoding="utf-8")).get("project", {}).get("name")
        if isinstance(name, str):
            return name
    return root.name


class Results:
    """Where the scan and the recording of one project are kept between commands, outside the project."""

    def __init__(self, *, directory: Path) -> None:
        self.directory = directory

    @classmethod
    def of(cls, root: Path) -> Results:
        # A Windows anchor (`C:\`, `\\server\share\`) is itself absolute: joined as is, it would replace the home.
        slug = re.sub(r"[^\w.]+", "-", str(root.resolve())).strip("-")
        return cls(directory=Path.home() / ".cache" / "schematic" / slug)

    @property
    def scan_file(self) -> Path:
        return self.directory / "scan.json"

    @property
    def recording_file(self) -> Path:
        """Where the flows of the tests that pytest ran are kept."""
        return self.directory / "recording.json"

    @property
    def browser_recording_file(self) -> Path:
        """Where the flows of the tests that Playwright ran in the browser are kept."""
        return self.directory / "recording.browser.json"

    @property
    def work_dir(self) -> Path:
        """Where an analyser keeps what it builds between scans."""
        return self.directory / "work"

    def scan(self) -> StaticScan:
        if not self.scan_file.is_file():
            raise MissingResultError("no scan yet: run `schematic scan` first")
        return StaticScan.model_validate_json(self.scan_file.read_bytes())

    def export_dir(self, revision: Revision) -> Path:
        return self.directory / "exports" / revision.sha

    def export_list(self, revision: Revision) -> Path:
        """Where the paths an export was made of are listed."""
        return self.directory / "exports" / f"{revision.sha}.json"

    def revision_scan_file(self, sha: str) -> Path:
        return self.directory / "revisions" / f"{sha}.scan.json"

    def revision_file(self, sha: str) -> Path:
        return self.directory / "revisions" / f"{sha}.revision.json"

    def revisions(self) -> tuple[Revision, ...]:
        """The scanned revisions, newest commit first."""
        folder = self.directory / "revisions"
        found = (
            [
                Revision.model_validate_json(path.read_bytes())
                for path in sorted(folder.glob("*.revision.json"))
                if (folder / path.name.replace(".revision.json", ".scan.json")).is_file()
            ]
            if folder.is_dir()
            else []
        )
        return tuple(sorted(found, key=lambda revision: revision.date, reverse=True))

    def revision_scan(self, sha: str) -> StaticScan:
        path = self.revision_scan_file(sha)
        if not path.is_file():
            raise MissingResultError(f"no scan of {sha}: run `schematic scan --revision {sha}`")
        return StaticScan.model_validate_json(path.read_bytes())

    def has_scan(self) -> bool:
        return self.scan_file.is_file()

    def has_recording(self) -> bool:
        return self.recording_file.is_file() or self.browser_recording_file.is_file()

    def stamp(self) -> tuple[int, ...]:
        """When each result was last written: a scan, a recording or a revision scanned anew changes it."""
        kept = (self.scan_file, self.recording_file, self.browser_recording_file, self.directory / "revisions")
        return tuple(path.stat().st_mtime_ns if path.exists() else 0 for path in kept)

    def recordings(self) -> tuple[Recording, ...]:
        """What each runner recorded when it last ran: pytest, then Playwright."""
        if not self.has_recording():
            raise MissingResultError("no recording yet: run `schematic record` first")
        return tuple(
            Recording.model_validate_json(path.read_bytes())
            for path in (self.recording_file, self.browser_recording_file)
            if path.is_file()
        )

    def recording(self) -> Recording:
        """The flows of every runner as one recording."""
        return reduce(Recording.joined, self.recordings())
