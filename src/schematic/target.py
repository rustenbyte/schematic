import os
import re
import subprocess
import tomllib
from collections.abc import Sequence
from importlib.resources import as_file, files
from pathlib import Path
from typing import NamedTuple

from schematic.errors import MissingResultError, ProbeFailedError, TargetError
from schematic.recording import Recording
from schematic.revision import Repository, Revision
from schematic.scan import Language, StaticScan

INTERPRETERS = (Path(".venv/bin/python"), Path(".venv/Scripts/python.exe"))


class Package(NamedTuple):
    """A package of the project: the name its code goes by, the folder that holds it, and its language."""

    name: str
    directory: Path
    language: Language

    @classmethod
    def python(cls, directory: Path) -> Package:
        """A Python package, which goes by the name of its folder, as it is imported."""
        return cls(name=directory.name, directory=directory, language=Language.PYTHON)


class Target:
    """The project under analysis: the probes run in its own interpreter, so they see its types and its tests."""

    def __init__(self, *, root: Path, packages: Sequence[Package], interpreter: Path, project: str = "") -> None:
        self.root = root
        self.packages = tuple(packages)
        self.interpreter = interpreter
        self.project = project or project_name(root)

    @classmethod
    def at(cls, root: Path, *, packages: Sequence[str] = ()) -> Target:
        """The project at `root`, with the packages named, each as `name` or as a folder such as `server/api`."""
        # Not resolve(): that turns a mapped drive into its UNC share, and Python names the files it runs by the drive.
        root = Path(os.path.abspath(root))  # noqa: PTH100
        found = tuple(Package.python(package_dir(root, name)) for name in packages or (project_package(root),))
        names = [package.name for package in found]
        if len(set(names)) < len(names):
            raise TargetError(f"two packages have one name: {', '.join(sorted(names))}")
        interpreter = next((root / path for path in INTERPRETERS if (root / path).is_file()), None)
        if interpreter is None:
            raise TargetError(f"no virtual environment in {root / '.venv'}")
        return cls(root=root, packages=found, interpreter=interpreter)

    @property
    def sources(self) -> tuple[str, ...]:
        """The package folders, relative to the project root."""
        return tuple(package.directory.relative_to(self.root).as_posix() for package in self.packages)

    def scan(self, *, output: Path) -> StaticScan:
        self._run("static_scan.py", output)
        scan = StaticScan.model_validate_json(output.read_bytes()).model_copy(
            update={
                "project": self.project,
                "sources": self.sources,
                "languages": tuple(package.language for package in self.packages),
            }
        )
        output.write_text(scan.model_dump_json(), encoding="utf-8")
        return scan

    def scan_revision(self, revision: Revision, *, results: Results) -> StaticScan:
        """Scan the packages as they were at a revision, from an export of their files, with this interpreter."""
        tree = results.export_dir(revision)
        if not tree.is_dir():
            Repository(root=self.root).export(revision, ("pyproject.toml", *self.sources), into=tree)
        exported = Target(
            root=tree,
            packages=tuple(
                Package(name=package.name, directory=tree / source, language=package.language)
                for package, source in zip(self.packages, self.sources, strict=True)
            ),
            interpreter=self.interpreter,
            project=self.project,
        )
        scan = exported.scan(output=results.revision_scan_file(revision.sha))
        results.revision_file(revision.sha).write_text(revision.model_dump_json(), encoding="utf-8")
        return scan

    def record(self, pytest_args: tuple[str, ...], *, output: Path) -> Recording:
        self._run("flow_recorder.py", output, *pytest_args)
        return Recording.model_validate_json(output.read_bytes())

    def _run(self, probe: str, output: Path, *arguments: str) -> None:
        output.parent.mkdir(parents=True, exist_ok=True)
        with as_file(files("schematic.probes") / probe) as script:
            # -I keeps the target's PYTHONPATH and user site out; -B keeps .pyc files out of its tree.
            finished = subprocess.run(
                [
                    str(self.interpreter),
                    "-I",
                    "-B",
                    str(script),
                    os.pathsep.join(str(package.directory) for package in self.packages),
                    str(output),
                    *arguments,
                ],
                cwd=self.root,
                check=False,
            )
        if finished.returncode != 0:
            raise ProbeFailedError(f"{probe} stopped with exit code {finished.returncode} in {self.root}")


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
        return self.directory / "recording.json"

    def scan(self) -> StaticScan:
        if not self.scan_file.is_file():
            raise MissingResultError("no scan yet: run `schematic scan` first")
        return StaticScan.model_validate_json(self.scan_file.read_bytes())

    def export_dir(self, revision: Revision) -> Path:
        return self.directory / "exports" / revision.sha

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
        return self.recording_file.is_file()

    def recording(self) -> Recording:
        if not self.recording_file.is_file():
            raise MissingResultError("no recording yet: run `schematic record` first")
        return Recording.model_validate_json(self.recording_file.read_bytes())
