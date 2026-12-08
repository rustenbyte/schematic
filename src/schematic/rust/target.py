"""A Rust crate as a target: rust-analyzer indexes it, and the index is read into a scan."""

import json
import shutil
import subprocess
import sys
import tomllib
from collections.abc import Sequence
from pathlib import Path
from typing import TYPE_CHECKING

from schematic.errors import ProbeFailedError, TargetError
from schematic.recording import Recording
from schematic.revision import Repository, Revision
from schematic.rust.crate import Crate
from schematic.rust.scan import Reading
from schematic.scan import StaticScan
from schematic.scip import read_index

if TYPE_CHECKING:
    from schematic.target import Results

MANIFEST = "Cargo.toml"
ANALYSER = "rust-analyzer"
COMPILER = "rustc"
COMPONENTS = "rustup component add rust-analyzer rust-src"
LIBRARY_SOURCES = Path("lib/rustlib/src/rust/library")
CONFIG_FILE = "rust-analyzer.json"
INDEX_FILE = "index.scip"
LOG_FILE = "rust-analyzer.log"
BUILD_DIR = "target"


class RustTarget:
    """A Rust crate under analysis, indexed by the rust-analyzer of its own toolchain.

    The analyser builds what the crate's macros and build scripts need, as `cargo check` does. That goes to `work`,
    beside the index and what the analyser said, so that nothing is written into the crate. Tests are left out
    of the index, and so is what only a feature that is off by default switches on.
    """

    def __init__(
        self, *, root: Path, crate_dir: Path, work: Path, analyser: Sequence[str] = (), project: str = ""
    ) -> None:
        self.root = root
        self.crate_dir = crate_dir
        self.work = work
        self.project = project or crate_name(crate_dir)
        self._analyser = tuple(analyser)

    @property
    def sources(self) -> tuple[str, ...]:
        """The crate's folder, relative to the project root."""
        return (self.crate_dir.relative_to(self.root).as_posix(),)

    def scan(self, *, output: Path) -> StaticScan:
        crate = Crate(index=read_index(self._index()), directory=self.crate_dir, package=self.project)
        scan = Reading(crate).scan().model_copy(update={"project": self.project, "sources": self.sources})
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(scan.model_dump_json(), encoding="utf-8")
        return scan

    def scan_revision(self, revision: Revision, *, results: Results) -> StaticScan:
        """Scan the crate as it was at a revision, from an export of its folder; what was built is used again."""
        tree = results.export_dir(revision)
        if not tree.is_dir():
            Repository(root=self.root).export(revision, self.sources, into=tree)
        exported = RustTarget(
            root=tree,
            crate_dir=tree / self.sources[0],
            work=self.work,
            analyser=self._analyser,
            project=self.project,
        )
        scan = exported.scan(output=results.revision_scan_file(revision.sha))
        results.revision_file(revision.sha).write_text(revision.model_dump_json(), encoding="utf-8")
        return scan

    def record(self, pytest_args: tuple[str, ...], *, output: Path) -> Recording:
        raise TargetError(f"{self.project} is a Rust crate: flows are recorded from the tests of a Python project only")

    def _index(self) -> bytes:
        analyser = self._analyser or checked_analyser(self.crate_dir)
        self.work.mkdir(parents=True, exist_ok=True)
        config = self.work / CONFIG_FILE
        settings = {"cfg": {"setTest": False}, "cargo": {"targetDir": str(self.work / BUILD_DIR)}}
        config.write_text(json.dumps(settings), encoding="utf-8")
        index = self.work / INDEX_FILE
        index.unlink(missing_ok=True)
        log = self.work / LOG_FILE
        sys.stderr.write(f"{ANALYSER} indexes {self.crate_dir}: its first run builds what the crate depends on\n")
        sys.stderr.flush()
        # The analyser reports every oddity of its own as an error: kept beside the index, shown when it fails.
        with log.open("wb") as said:
            finished = subprocess.run(
                [*analyser, "scip", str(self.crate_dir), "--output", str(index), "--config-path", str(config)],
                cwd=self.crate_dir,
                stdout=said,
                stderr=subprocess.STDOUT,
                check=False,
            )
        if finished.returncode != 0 or not index.is_file():
            raise ProbeFailedError(
                f"{ANALYSER} stopped with exit code {finished.returncode} on {self.crate_dir}: see {log}"
            )
        return index.read_bytes()


def crate_name(crate_dir: Path) -> str:
    """The name of the package a crate's manifest declares."""
    manifest = crate_dir / MANIFEST
    if not manifest.is_file():
        raise TargetError(f"no {MANIFEST} in {crate_dir}")
    name = tomllib.loads(manifest.read_text(encoding="utf-8")).get("package", {}).get("name")
    if not isinstance(name, str):
        raise TargetError(f"{manifest} declares no package: name the folder of one crate with --package")
    return name


def checked_analyser(crate_dir: Path) -> tuple[str, ...]:
    """The command that runs rust-analyzer for a crate, once it is seen to run and to have what it needs.

    rustup puts a `rust-analyzer` on the PATH that only passes on to the toolchain's own, so finding it there
    does not say it is installed. Without the standard library's sources the analyser resolves no call into it.
    """
    analyser = shutil.which(ANALYSER)
    compiler = shutil.which(COMPILER)
    if analyser is None or compiler is None:
        missing = ANALYSER if analyser is None else COMPILER
        raise TargetError(f"{missing} is not on the PATH: a Rust crate is scanned with its own toolchain")
    if _run(analyser, "--version", cwd=crate_dir) is None:
        raise TargetError(f"{ANALYSER} is not installed for the toolchain of {crate_dir}: run `{COMPONENTS}`")
    sysroot = _run(compiler, "--print", "sysroot", cwd=crate_dir)
    if sysroot is None or not (Path(sysroot) / LIBRARY_SOURCES).is_dir():
        raise TargetError(f"the toolchain of {crate_dir} lacks the standard library's sources: run `{COMPONENTS}`")
    return (analyser,)


def _run(*command: str, cwd: Path) -> str | None:
    """What a command prints, None when it fails."""
    finished = subprocess.run(command, cwd=cwd, capture_output=True, check=False)
    return finished.stdout.decode().strip() if finished.returncode == 0 else None
