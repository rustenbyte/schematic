"""A Rust crate as a package of the target: rust-analyzer indexes it, and the index is read into a scan."""

import json
import shutil
import subprocess
import sys
import tomllib
from collections.abc import Sequence
from pathlib import Path

from schematic.errors import ProbeFailedError, TargetError
from schematic.rust.crate import Crate
from schematic.rust.names import module_name
from schematic.rust.scan import Reading
from schematic.scan import StaticScan
from schematic.scip import read_index

MANIFEST = "Cargo.toml"
ANALYSER = "rust-analyzer"
COMPILER = "rustc"
COMPONENTS = "rustup component add rust-analyzer rust-src"
LIBRARY_SOURCES = Path("lib/rustlib/src/rust/library")
CONFIG_FILE = "rust-analyzer.json"
INDEX_FILE = "index.scip"
LOG_FILE = "rust-analyzer.log"
BUILD_DIR = "target"


def read_crate(crate_dir: Path, *, work: Path, analyser: Sequence[str] = ()) -> StaticScan:
    """The scan of one crate, indexed by the rust-analyzer of its own toolchain.

    The analyser builds what the crate's macros and build scripts need, as `cargo check` does. That goes to `work`,
    beside the index and what the analyser said, so that nothing is written into the crate. Tests are left out
    of the index, and so is what only a feature that is off by default switches on. `analyser` is the command that
    runs the analyser, where it is not the one of the crate's toolchain.
    """
    index = read_index(indexed(crate_dir, work=work, analyser=analyser or checked_analyser(crate_dir)))
    return Reading(Crate(index=index, directory=crate_dir, package=crate_name(crate_dir))).scan()


def indexed(crate_dir: Path, *, work: Path, analyser: Sequence[str]) -> bytes:
    """The index the analyser writes of a crate, into `work`."""
    work.mkdir(parents=True, exist_ok=True)
    config = work / CONFIG_FILE
    settings = {"cfg": {"setTest": False}, "cargo": {"targetDir": str(work / BUILD_DIR)}}
    config.write_text(json.dumps(settings), encoding="utf-8")
    index = work / INDEX_FILE
    index.unlink(missing_ok=True)
    log = work / LOG_FILE
    sys.stderr.write(f"{ANALYSER} indexes {crate_dir}: its first run builds what the crate depends on\n")
    sys.stderr.flush()
    # The analyser reports every oddity of its own as an error: kept beside the index, shown when it fails.
    with log.open("wb") as said:
        finished = subprocess.run(
            [*analyser, "scip", str(crate_dir), "--output", str(index), "--config-path", str(config)],
            cwd=crate_dir,
            stdout=said,
            stderr=subprocess.STDOUT,
            check=False,
        )
    if finished.returncode != 0 or not index.is_file():
        raise ProbeFailedError(f"{ANALYSER} stopped with exit code {finished.returncode} on {crate_dir}: see {log}")
    return index.read_bytes()


def is_crate(directory: Path) -> bool:
    return (directory / MANIFEST).is_file()


def package_name(crate_dir: Path) -> str:
    """The name the code of a crate goes by: the name of its package, as a path of Rust writes it."""
    return module_name(crate_name(crate_dir))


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
