import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from schematic.cli import main
from schematic.errors import ProbeFailedError, TargetError
from schematic.revision import Repository
from schematic.rust.target import RustTarget, crate_name
from schematic.scan import CallKind, Language, StaticScan
from schematic.target import Results, Target, target_at

SAMPLE = Path(__file__).parent / "rust_sample"
ANALYSER = """
import shutil
import sys

arguments = sys.argv[1:]
print("the analyser says what it does")
if arguments[0] != "scip":
    sys.exit(3)
shutil.copy({index!r}, arguments[arguments.index("--output") + 1])
"""
MANIFEST = '[package]\nname = "{name}"\nversion = "0.1.0"\n'


def analyser_runs() -> bool:
    """Whether rust-analyzer runs here: rustup's stand-in for it is on the PATH also where it is not installed."""
    analyser = shutil.which("rust-analyzer")
    if analyser is None or shutil.which("rustc") is None:
        return False
    return subprocess.run([analyser, "--version"], capture_output=True, check=False).returncode == 0


def crate_in(folder: Path, name: str = "shop") -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "Cargo.toml").write_text(MANIFEST.format(name=name), encoding="utf-8")
    return folder


def git(root: Path, *arguments: str) -> None:
    command = [
        shutil.which("git") or "git",
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.invalid",
        *arguments,
    ]
    when = "2026-01-01T12:00:00+00:00"
    environment = {**os.environ, "GIT_AUTHOR_DATE": when, "GIT_COMMITTER_DATE": when}
    subprocess.run(command, cwd=root, check=True, capture_output=True, env=environment)


def within(scan: StaticScan) -> tuple[object, ...]:
    """What a drawing of the crate rests on, without the paths of its files and the names of the standard library."""
    return (
        [module.name for module in scan.modules],
        [
            (found.fullname, found.module, found.line, found.is_async, found.params, found.returns)
            for found in scan.functions
        ],
        [(found.fullname, found.module, found.line, found.kinds, found.methods, found.init) for found in scan.classes],
        sorted(
            (call.caller, call.line, call.kind, call.target)
            for call in scan.calls
            if call.target.startswith(("rust_sample", "axum")) or call.kind in (CallKind.VALUE, CallKind.UNRESOLVED)
        ),
        scan.references,
        [binding for binding in scan.bindings if not binding.protocol.startswith("core.")],
        scan.routes,
        scan.mounts,
        scan.libraries,
    )


@pytest.fixture
def analyser(tmp_path: Path) -> tuple[str, ...]:
    """A stand-in for rust-analyzer that hands out the index recorded of the sample."""
    script = tmp_path / "analyser.py"
    script.write_text(ANALYSER.format(index=str(SAMPLE / "index.scip")), encoding="utf-8")
    return (sys.executable, str(script))


def test_a_crate_is_indexed_by_its_analyser_and_the_scan_is_kept(tmp_path: Path, analyser: tuple[str, ...]) -> None:
    work = tmp_path / "work"
    target = RustTarget(root=SAMPLE, crate_dir=SAMPLE, work=work, analyser=analyser)
    scan = target.scan(output=tmp_path / "results" / "scan.json")
    assert (scan.languages, scan.project, scan.sources, scan.packages) == (
        (Language.RUST,),
        "rust-sample",
        (".",),
        ("rust_sample",),
    )
    assert StaticScan.model_validate_json((tmp_path / "results" / "scan.json").read_bytes()) == scan
    assert (work / "rust-analyzer.log").read_text(encoding="utf-8").strip() == "the analyser says what it does"


def test_the_analyser_leaves_tests_out_and_builds_outside_the_crate(tmp_path: Path, analyser: tuple[str, ...]) -> None:
    work = tmp_path / "work"
    RustTarget(root=SAMPLE, crate_dir=SAMPLE, work=work, analyser=analyser).scan(output=tmp_path / "scan.json")
    assert json.loads((work / "rust-analyzer.json").read_text(encoding="utf-8")) == {
        "cfg": {"setTest": False},
        "cargo": {"targetDir": str(work / "target")},
    }


def test_a_crate_in_a_folder_of_the_project_is_its_source(tmp_path: Path, analyser: tuple[str, ...]) -> None:
    crate = tmp_path / "project" / "backend"
    shutil.copytree(SAMPLE, crate)
    target = RustTarget(root=tmp_path / "project", crate_dir=crate, work=tmp_path / "work", analyser=analyser)
    scan = target.scan(output=tmp_path / "scan.json")
    assert scan.sources == ("backend",)
    assert {Path(module.path).is_relative_to(crate) for module in scan.modules} == {True}


def test_an_analyser_that_fails_is_reported_with_where_it_said_why(tmp_path: Path) -> None:
    script = tmp_path / "analyser.py"
    script.write_text("import sys\nprint('no such crate')\nsys.exit(3)\n", encoding="utf-8")
    target = RustTarget(root=SAMPLE, crate_dir=SAMPLE, work=tmp_path / "work", analyser=(sys.executable, str(script)))
    with pytest.raises(
        ProbeFailedError, match=r"rust-analyzer stopped with exit code 3 on .*: see .*rust-analyzer\.log"
    ):
        target.scan(output=tmp_path / "scan.json")
    assert (tmp_path / "work" / "rust-analyzer.log").read_text(encoding="utf-8").strip() == "no such crate"


def test_a_revision_is_scanned_from_an_export_of_the_crates_folder(tmp_path: Path, analyser: tuple[str, ...]) -> None:
    root = tmp_path / "project"
    shutil.copytree(SAMPLE, root / "backend")
    (root / "notes.txt").write_text("no part of the crate\n", encoding="utf-8")
    git(root, "init", "-q")
    git(root, "add", ".")
    git(root, "commit", "-q", "-m", "Take orders")
    revision = Repository(root=root).resolve("HEAD")
    results = Results(directory=tmp_path / "results")
    target = RustTarget(root=root, crate_dir=root / "backend", work=results.work_dir, analyser=analyser)
    scan = target.scan_revision(revision, results=results)
    export = results.export_dir(revision)
    assert sorted(found.name for found in export.iterdir()) == ["backend"]
    assert {Path(module.path).is_relative_to(export / "backend") for module in scan.modules} == {True}
    assert [found.sha for found in results.revisions()] == [revision.sha]
    assert results.revision_scan(revision.sha) == scan


def test_flows_are_not_recorded_of_a_crate(tmp_path: Path) -> None:
    target = RustTarget(root=SAMPLE, crate_dir=SAMPLE, work=tmp_path)
    with pytest.raises(TargetError, match="rust-sample is a Rust crate: flows are recorded from the tests of a Python"):
        target.record((), output=tmp_path / "recording.json")


def test_a_manifest_without_a_package_is_refused(tmp_path: Path) -> None:
    (tmp_path / "Cargo.toml").write_text('[workspace]\nmembers = ["api"]\n', encoding="utf-8")
    with pytest.raises(TargetError, match="declares no package: name the folder of one crate with --package"):
        crate_name(tmp_path)


def test_a_manifest_at_the_root_makes_the_project_a_crate(tmp_path: Path) -> None:
    target = target_at(crate_in(tmp_path), work=tmp_path / "work")
    assert isinstance(target, RustTarget)
    assert (target.crate_dir, target.project, target.sources) == (tmp_path, "shop", (".",))


def test_the_one_crate_a_folder_below_the_root_is_found(tmp_path: Path) -> None:
    crate_in(tmp_path / "backend", "shop-backend")
    crate_in(tmp_path / ".cache", "hidden")
    (tmp_path / "frontend").mkdir()
    target = target_at(tmp_path, work=tmp_path / "work")
    assert isinstance(target, RustTarget)
    assert (target.root, target.crate_dir, target.sources) == (tmp_path, tmp_path / "backend", ("backend",))


def test_several_crates_below_the_root_are_listed_to_choose_from(tmp_path: Path) -> None:
    crate_in(tmp_path / "backend")
    crate_in(tmp_path / "tools")
    with pytest.raises(TargetError, match=r"several crates in .*: name one with --package \(backend, tools\)"):
        target_at(tmp_path, work=tmp_path / "work")
    target = target_at(tmp_path, packages=("tools",), work=tmp_path / "work")
    assert isinstance(target, RustTarget)
    assert target.crate_dir == tmp_path / "tools"


def test_a_pyproject_at_the_root_makes_the_project_python_also_beside_a_crate(tmp_path: Path) -> None:
    (tmp_path / "pyproject.toml").write_text('[project]\nname = "shop"\n', encoding="utf-8")
    (tmp_path / "shop").mkdir()
    (tmp_path / "shop" / "__init__.py").write_text("", encoding="utf-8")
    interpreter = tmp_path / ".venv" / "bin" / "python"
    interpreter.parent.mkdir(parents=True)
    interpreter.write_text("", encoding="utf-8")
    crate_in(tmp_path / "native")
    assert isinstance(target_at(tmp_path, work=tmp_path / "work"), Target)
    assert isinstance(target_at(tmp_path, packages=("shop",), work=tmp_path / "work"), Target)
    assert isinstance(target_at(tmp_path, packages=("native",), work=tmp_path / "work"), RustTarget)
    with pytest.raises(TargetError, match="native is a Rust crate, and a crate is scanned on its own"):
        target_at(tmp_path, packages=("shop", "native"), work=tmp_path / "work")


def test_a_folder_that_is_neither_is_refused_as_before(tmp_path: Path) -> None:
    with pytest.raises(TargetError, match=r"no pyproject\.toml in .*: name the package with --package"):
        target_at(tmp_path, work=tmp_path / "work")


def test_the_command_line_lists_the_routes_of_a_crate_and_refuses_to_record(
    home: Path, rust_scan: StaticScan, capsys: pytest.CaptureFixture[str]
) -> None:
    results = Results.of(SAMPLE)
    results.directory.mkdir(parents=True)
    results.scan_file.write_text(rust_scan.model_dump_json(), encoding="utf-8")
    assert main(["--project", str(SAMPLE), "routes"]) == 0
    assert capsys.readouterr().out.splitlines() == [
        "GET /api/orders       orders.handlers.list_orders",
        "POST /api/orders      orders.handlers.create_order",
        "GET /api/orders/{id}  orders.handlers.get_order",
        "GET /health           health",
        "POST /login           auth.login",
    ]
    assert main(["--project", str(SAMPLE), "record"]) == 2
    assert capsys.readouterr().err == (
        "schematic: rust-sample is a Rust crate: flows are recorded from the tests of a Python project only\n"
    )


@pytest.mark.skipif(not analyser_runs(), reason="rust-analyzer is not installed for the toolchain here")
def test_the_recorded_index_is_what_the_analyser_makes(tmp_path: Path, rust_scan: StaticScan) -> None:
    crate = tmp_path / "rust_sample"
    shutil.copytree(SAMPLE, crate, ignore=shutil.ignore_patterns("index.scip"))
    before = sorted(found.relative_to(crate) for found in crate.rglob("*"))
    scan = RustTarget(root=crate, crate_dir=crate, work=tmp_path / "work").scan(output=tmp_path / "scan.json")
    assert within(scan) == within(rust_scan)
    assert sorted(found.relative_to(crate) for found in crate.rglob("*")) == before
