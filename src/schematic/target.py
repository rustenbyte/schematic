import json
import os
import re
import shutil
import subprocess
import tomllib
from collections.abc import Callable, Sequence
from functools import reduce
from importlib.resources import as_file, files
from pathlib import Path
from typing import NamedTuple, Protocol

from schematic.errors import MissingResultError, ProbeFailedError, TargetError
from schematic.recording import Recording
from schematic.revision import Repository, Revision
from schematic.rust.target import MANIFEST, RustTarget
from schematic.scan import Language, StaticScan

INTERPRETERS = (Path(".venv/bin/python"), Path(".venv/Scripts/python.exe"))
PYPROJECT = "pyproject.toml"
ANGULAR = "angular.json"
# What says a folder holds TypeScript, where no Angular workspace names it.
TYPESCRIPT_MARKS = ("tsconfig.json", "package.json")
# The settings TypeScript is built with, which stand in the folders above its sources.
SETTINGS = re.compile(r"(angular|package|tsconfig[\w.-]*)\.json")
# The probe that scans the packages of each language.
PROBES = {Language.PYTHON: "static_scan.py", Language.TYPESCRIPT: "typescript_scan.mjs"}
# What says a folder is where the Playwright tests of a frontend are run from.
PLAYWRIGHT_CONFIG = re.compile(r"playwright\.config\.[cm]?[jt]s")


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


class ScanTarget(Protocol):
    """A project under analysis, in whatever language it is written: what the command line asks of one."""

    root: Path

    def scan(self, *, output: Path) -> StaticScan: ...

    def scan_revision(self, revision: Revision, *, results: Results) -> StaticScan: ...

    def record(self, pytest_args: tuple[str, ...], *, output: Path) -> Recording: ...


class Target:
    """The project under analysis, scanned by what it is built with itself.

    The probes for Python run in the project's own interpreter, so they see its types and its tests. The probe for
    TypeScript runs in Node with the `typescript` of the project's own `node_modules`.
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
    ) -> None:
        self.root = root
        self.packages = tuple(packages)
        self.interpreter = interpreter
        self.node = node
        self.project = project or project_name(root)
        # For an export of the sources: the root of the working tree, whose `node_modules` it is scanned against.
        self.installed = installed

    @classmethod
    def at(cls, root: Path, *, packages: Sequence[str] = ()) -> Target:
        """The project at `root`, with the packages named.

        A package is named as `name`, as a folder such as `server/api`, or as `name=folder` to give a TypeScript
        folder a name of its own. A folder with an `angular.json` names every project of that workspace.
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
        return cls(root=root, packages=found, interpreter=interpreter, node=Path(node) if node else None)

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
                part = output.with_name(f"{output.stem}.{language.value}{output.suffix}")
                self._run(language, part)
                scanned = StaticScan.model_validate_json(part.read_bytes())
                part.unlink()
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
        output.write_text(scan.model_dump_json(), encoding="utf-8")
        return scan

    def scan_revision(self, revision: Revision, *, results: Results) -> StaticScan:
        """Scan the packages as they were at a revision, from an export of their files.

        The export holds the sources and the settings they are built with. What is installed is that of the
        working tree: its interpreter for Python, its `node_modules` for TypeScript.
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


def target_at(root: Path, *, packages: Sequence[str] = (), work: Path) -> ScanTarget:
    """The project at `root`, as a target of the language it is written in.

    A folder named as a package that holds a `Cargo.toml` is a Rust crate. With no such folder, a `pyproject.toml`
    at the root makes it a Python project, a `Cargo.toml` there a crate, and so does the one `Cargo.toml` a folder
    below the root. `work` is where a crate's index and what its analyser builds are kept.
    """
    root = Path(os.path.abspath(root))  # noqa: PTH100
    crates = [name for name in packages if (root / name / MANIFEST).is_file()]
    if crates:
        if len(packages) > 1:
            raise TargetError(f"{crates[0]} is a Rust crate, and a crate is scanned on its own: name it alone")
        return RustTarget(root=root, crate_dir=Path(os.path.abspath(root / crates[0])), work=work)  # noqa: PTH100
    if packages or (root / PYPROJECT).is_file():
        return Target.at(root, packages=packages)
    if (root / MANIFEST).is_file():
        return RustTarget(root=root, crate_dir=root, work=work)
    below = sorted(found.parent for found in root.glob(f"*/{MANIFEST}") if not found.parent.name.startswith("."))
    if len(below) > 1:
        names = ", ".join(found.name for found in below)
        raise TargetError(f"several crates in {root}: name one with --package ({names})")
    if below:
        return RustTarget(root=root, crate_dir=below[0], work=work)
    return Target.at(root)


def is_package(path: Path) -> bool:
    """A regular package, or a namespace package: a folder without `__init__.py` that holds Python modules."""
    if (path / "__init__.py").is_file():
        return True
    return path.is_dir() and next(path.rglob("*.py"), None) is not None


def package_dir(root: Path, name: str) -> Path:
    candidates = (root / "src" / name, root / name)
    found = next((path for path in candidates if is_package(path)), None)
    if found is None:
        raise TargetError(f"no package {name!r} in {root} or {root / 'src'}")
    return found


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
    """The packages a folder is: a Python package, the projects of an Angular workspace, or TypeScript sources."""
    if (directory / "__init__.py").is_file():
        return (Package.python(directory),)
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
        if (directory / "__init__.py").is_file() or not has_typescript(directory):
            raise TargetError(f"only TypeScript is named apart from its folder, and {directory} holds none")
        return (Package.typescript(name, directory),)
    for directory in (root / "src" / folder, root / folder):
        if directory.is_dir() and (found := packages_in(root, Path(os.path.normpath(directory)))):
            return found
    raise TargetError(f"no package {folder!r} in {root} or {root / 'src'}")


def project_packages(root: Path) -> tuple[Package, ...]:
    """The packages of a project that names none: the one its pyproject.toml names, and its Angular projects."""
    angular = angular_packages(root) if (root / ANGULAR).is_file() else ()
    if angular and not (root / "pyproject.toml").is_file():
        return angular
    return (Package.python(package_dir(root, project_package(root))), *angular)


def project_name(root: Path) -> str:
    """The project's name from its pyproject.toml, else its folder's name."""
    pyproject = root / "pyproject.toml"
    if pyproject.is_file():
        name = tomllib.loads(pyproject.read_text(encoding="utf-8")).get("project", {}).get("name")
        if isinstance(name, str):
            return name
    return root.name


def project_package(root: Path) -> str:
    pyproject = root / "pyproject.toml"
    if not pyproject.is_file():
        raise TargetError(f"no pyproject.toml in {root}: name the package with --package")
    name = tomllib.loads(pyproject.read_text(encoding="utf-8")).get("project", {}).get("name")
    if not isinstance(name, str):
        raise TargetError(f"{pyproject} names no project: name the package with --package")
    return name.replace("-", "_")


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
