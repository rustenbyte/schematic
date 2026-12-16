"""How a project that names no packages is found: its Python packages by its pyproject.toml, its frontends beside."""

import json
from pathlib import Path

import pytest
from storefront import write

from schematic.errors import TargetError
from schematic.scan import Language
from schematic.target import Package, project_packages

PROJECT = '[project]\nname = "order-desk"\n'


def python(root: Path, folder: str) -> Package:
    return Package.python(root / folder)


def test_the_packages_hatch_builds_are_the_python_packages(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "pyproject.toml": PROJECT
            + '[tool.hatch.build.targets.wheel]\npackages = ["backend/src/order_desk", "backend/src/tools"]\n',
            "backend/src/order_desk/__init__.py": "",
            "backend/src/tools/run.py": "",
        },
    )
    assert project_packages(tmp_path) == (
        python(tmp_path, "backend/src/order_desk"),
        python(tmp_path, "backend/src/tools"),
    )


def test_the_packages_poetry_builds_are_the_python_packages(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "pyproject.toml": PROJECT + '[tool.poetry]\npackages = [{ include = "prime", from = "lib" }]\n',
            "lib/prime/__init__.py": "",
        },
    )
    assert project_packages(tmp_path) == (python(tmp_path, "lib/prime"),)


@pytest.mark.parametrize(
    "settings",
    [
        '[tool.setuptools.package-dir]\n"" = "code"\n',
        '[tool.setuptools.packages.find]\nwhere = ["code"]\n',
        '[tool.uv.build-backend]\nmodule-root = "code"\n',
        '[tool.pdm.build]\npackage-dir = "code"\n',
        '[tool.maturin]\npython-source = "code"\n',
    ],
)
def test_the_package_by_the_project_s_name_is_found_in_the_folder_given_to_the_build_backend(
    tmp_path: Path, settings: str
) -> None:
    write(tmp_path, {"pyproject.toml": PROJECT + settings, "code/order_desk/__init__.py": ""})
    assert project_packages(tmp_path) == (python(tmp_path, "code/order_desk"),)


def test_uv_may_give_the_package_a_name_of_its_own(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "pyproject.toml": PROJECT + '[tool.uv.build-backend]\nmodule-name = "prime"\n',
            "src/prime/__init__.py": "",
        },
    )
    assert project_packages(tmp_path) == (python(tmp_path, "src/prime"),)


def test_the_package_by_the_project_s_name_stands_in_src_or_at_the_root(tmp_path: Path) -> None:
    write(tmp_path, {"pyproject.toml": PROJECT, "order_desk/__init__.py": "", "src/order_desk/__init__.py": ""})
    assert project_packages(tmp_path) == (python(tmp_path, "src/order_desk"),)
    (tmp_path / "src" / "order_desk" / "__init__.py").unlink()
    assert project_packages(tmp_path) == (python(tmp_path, "order_desk"),)


def test_a_folder_given_outside_the_project_or_without_modules_is_passed_by(tmp_path: Path) -> None:
    write(
        tmp_path / "project",
        {
            "pyproject.toml": PROJECT + '[tool.hatch.build]\npackages = ["../elsewhere/order_desk", "empty", "."]\n',
            "src/order_desk/__init__.py": "",
        },
    )
    write(tmp_path, {"elsewhere/order_desk/__init__.py": ""})
    (tmp_path / "project" / "empty").mkdir()
    assert project_packages(tmp_path / "project") == (python(tmp_path, "project/src/order_desk"),)


def test_the_package_is_looked_for_a_folder_or_two_below_the_root(tmp_path: Path) -> None:
    write(
        tmp_path,
        {
            "pyproject.toml": PROJECT,
            "backend/src/order_desk/__init__.py": "",
            ".cache/order_desk/__init__.py": "",
            "frontend/node_modules/order_desk/__init__.py": "",
            "backend/build/order_desk/__init__.py": "",
            "backend/src/deeper/order_desk/__init__.py": "",
        },
    )
    assert project_packages(tmp_path) == (python(tmp_path, "backend/src/order_desk"),)


def test_several_packages_by_the_project_s_name_are_listed_to_choose_from(tmp_path: Path) -> None:
    write(
        tmp_path,
        {"pyproject.toml": PROJECT, "api/order_desk/__init__.py": "", "worker/src/order_desk/__init__.py": ""},
    )
    with pytest.raises(
        TargetError,
        match=r"several packages 'order_desk' in .*: name the folder of one with --package "
        r"\(api/order_desk, worker/src/order_desk\)",
    ):
        project_packages(tmp_path)


def test_a_project_without_its_package_is_refused(tmp_path: Path) -> None:
    write(tmp_path, {"pyproject.toml": PROJECT, "docs/index.md": ""})
    with pytest.raises(
        TargetError, match=r"no package 'order_desk' in .* or a folder below it: name its folder with --package"
    ):
        project_packages(tmp_path)
    (tmp_path / "pyproject.toml").write_text("[tool.ruff]\n", encoding="utf-8")
    with pytest.raises(TargetError, match=r"names no project: name the package with --package"):
        project_packages(tmp_path)


def test_the_python_packages_are_scanned_with_the_angular_projects_beside_them(tmp_path: Path) -> None:
    angular = {"projects": {"frontend": {"root": "", "sourceRoot": "src"}}}
    write(
        tmp_path,
        {
            "pyproject.toml": PROJECT + '[tool.hatch.build.targets.wheel]\npackages = ["backend/src/order_desk"]\n',
            "backend/src/order_desk/__init__.py": "",
            "frontend/angular.json": json.dumps(angular),
            "frontend/src/main.ts": "export {};\n",
        },
    )
    assert project_packages(tmp_path) == (
        python(tmp_path, "backend/src/order_desk"),
        Package(name="frontend", directory=tmp_path / "frontend" / "src", language=Language.TYPESCRIPT),
    )
