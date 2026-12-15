"""What the code of two states changed line by line, and what holds each changed line: a function, a class, a module.

A comparison of the sheets tells what the structure changed: parts, methods and calls added or removed. Code can
change without that, inside a function or in a module's own code; git tells which lines did. Each changed line is
held by the innermost function or class around it, and always by its module: those count as changed too.
"""

import ast
import re
import shutil
import subprocess
from collections import defaultdict
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path

from schematic.errors import TargetError
from schematic.scan import StaticScan

# What a module's own code is called among its methods: what runs as it is loaded, outside its functions and classes.
MODULE_SCOPE = "<module>"
HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")


@dataclass(frozen=True)
class FileLines:
    """The lines a change took out of a file of the base and put into a file of the head, by their paths there."""

    base_path: str | None
    head_path: str | None
    base: frozenset[int]
    head: frozenset[int]


@dataclass(frozen=True)
class Touched:
    """The names whose code changed, in each state: modules, classes, functions, and `<module>` for a module's own."""

    base: frozenset[str]
    head: frozenset[str]

    def has(self, name: str) -> bool:
        return name in self.base or name in self.head

    def module_scope(self, module: str) -> bool:
        return self.has(f"{module}.{MODULE_SCOPE}")


@dataclass(frozen=True)
class Span:
    """Where a function or class is in its file, by its full name; `function` tells which of the two it is."""

    name: str
    line: int
    end: int
    function: bool


def parse_diff(text: str) -> tuple[FileLines, ...]:
    """The changed lines of each file, from `git diff -U0`: a rename names both paths, an added file no base."""
    files: list[FileLines] = []
    base_path: str | None = None
    head_path: str | None = None
    base: set[int] = set()
    head: set[int] = set()
    started = False

    def close() -> None:
        if started and (base or head):
            files.append(
                FileLines(base_path=base_path, head_path=head_path, base=frozenset(base), head=frozenset(head))
            )

    for line in text.splitlines():
        if line.startswith("diff --git "):
            close()
            base_path = head_path = None
            base, head = set(), set()
            started = True
        elif line.startswith("--- "):
            base_path = path_of(line[4:])
        elif line.startswith("+++ "):
            head_path = path_of(line[4:])
        elif (hunk := HUNK.match(line)) is not None:
            old, old_count, new, new_count = hunk.groups()
            base.update(range(int(old), int(old) + int(old_count or "1")))
            head.update(range(int(new), int(new) + int(new_count or "1")))
    close()
    return tuple(files)


def path_of(named: str) -> str | None:
    """A path as a diff's `---` and `+++` lines name it: none for `/dev/null`, else without its `a/` or `b/`.

    git quotes a name with a quote, a backslash or a control character in it (`core.quotePath` is off, so not
    other characters): those are taken back.
    """
    named = named.rstrip("\t")
    if named == "/dev/null":
        return None
    if len(named) > 1 and named.startswith('"') and named.endswith('"'):
        named = re.sub(r'\\(["\\])', r"\1", named[1:-1]).replace("\\t", "\t").replace("\\n", "\n")
    return named[2:] if named[:2] in ("a/", "b/") else named


def python_spans(text: str, module: str) -> tuple[Span, ...]:
    """The functions and classes of a Python module with the lines they take, decorators included.

    A function inside a function is part of the one around it; a class's methods and inner classes are its own.
    """
    try:
        tree = ast.parse(text)
    except SyntaxError, ValueError:
        return ()
    return tuple(_spans(tree.body, module))


def _spans(body: Iterable[ast.stmt], prefix: str) -> Iterator[Span]:
    for node in body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            start = min((decorator.lineno for decorator in node.decorator_list), default=node.lineno)
            name = f"{prefix}.{node.name}"
            function = not isinstance(node, ast.ClassDef)
            yield Span(name=name, line=start, end=node.end_lineno or node.lineno, function=function)
            if not function:
                yield from _spans(node.body, name)


def scanned_spans(scan: StaticScan, module: str) -> tuple[Span, ...]:
    """The spans the scan knows of a module: its functions whose last line the probe of their language told, and
    each class to the end of its last method there (a field after that is the module's).

    A method that starts where its class does is the class's own code standing as a method (the constructor a
    TypeScript class without one is given, made of its fields): it gives the class its span and is no span itself.
    """
    functions = [
        Span(name=found.fullname, line=found.line, end=found.end, function=True)
        for found in scan.functions
        if found.module == module and found.end is not None and found.source is None
    ]
    classes = []
    for found in scan.classes:
        if found.module != module:
            continue
        members = [span for span in functions if span.name.startswith(f"{found.fullname}.")]
        whole = [span for span in members if span.line == found.line]
        functions = [span for span in functions if span not in whole]
        ends = [span.end for span in members]
        if ends and max(ends) >= found.line:
            classes.append(Span(name=found.fullname, line=found.line, end=max(ends), function=False))
    return (*classes, *functions)


def holders(lines: Iterable[int], spans: tuple[Span, ...], module: str) -> set[str]:
    """What holds each line: the module always, then each class and function around it.

    A line in no function is the own code of what holds it (`<module>` after its name): of the module, outside
    every class, or of the innermost class around it (a field, say).
    """
    held = {module}
    for line in lines:
        around = [span for span in spans if span.line <= line <= span.end]
        held.update(span.name for span in around)
        innermost = max(around, key=lambda span: span.line, default=None)
        if innermost is None:
            held.add(f"{module}.{MODULE_SCOPE}")
        elif not innermost.function:
            held.add(f"{innermost.name}.{MODULE_SCOPE}")
    return held


class Changes:
    """The lines git tells changed between two states of a project, and the names that hold them in each state.

    A state is a commit, or the working tree (`None`). What a state's scan was made of is read from where it was
    exported (a commit) or from the project itself (the working tree): `roots` gives each state's folder.
    """

    def __init__(self, *, root: Path) -> None:
        self._root = root
        git = shutil.which("git")
        if git is None:
            raise TargetError("git is not on the PATH")
        self._git = git

    def lines(self, base: str | None, head: str | None) -> tuple[FileLines, ...]:
        """What changed from `base` to `head`, by the paths below the project; nothing between two working trees."""
        if base is None and head is None:
            return ()
        command = [
            self._git,
            "-c",
            "core.quotePath=false",
            "diff",
            "-U0",
            "-M",
            "--no-color",
            "--no-ext-diff",
            "--relative",
        ]
        if base is None:
            command += ["-R", str(head)]
        elif head is None:
            command += [base]
        else:
            command += [base, head]
        finished = subprocess.run(command, cwd=self._root, capture_output=True, check=False)
        if finished.returncode != 0:
            detail = finished.stderr.decode(errors="replace").strip() or "git diff failed"
            raise TargetError(f"git diff in {self._root}: {detail}")
        return parse_diff(finished.stdout.decode(errors="replace"))

    def touched(self, base: tuple[str | None, StaticScan, Path], head: tuple[str | None, StaticScan, Path]) -> Touched:
        """The names whose code changed between two states, each given as its commit, its scan and its folder."""
        found = self.lines(base[0], head[0])
        base_lines: dict[str, set[int]] = defaultdict(set)
        head_lines: dict[str, set[int]] = defaultdict(set)
        for file in found:
            if file.base_path is not None:
                base_lines[file.base_path].update(file.base)
            if file.head_path is not None:
                head_lines[file.head_path].update(file.head)
        return Touched(base=names(base[1], base[2], base_lines), head=names(head[1], head[2], head_lines))


def relative_to(path: str, folder: Path) -> str | None:
    try:
        return Path(path).resolve().relative_to(folder).as_posix()
    except ValueError:
        return None


def names(scan: StaticScan, folder: Path, lines: dict[str, set[int]]) -> frozenset[str]:
    """The names of a state's scan that hold the changed lines of its files, which `folder` holds as the project.

    A function whose code is in a file of its own (an Angular component's template) holds all of that file.
    """
    held: set[str] = set()
    if not lines:
        return frozenset()
    within = folder.resolve()
    for found in scan.functions:
        if found.source is not None and lines.get(relative_to(found.source, within) or ""):
            held |= {found.fullname, found.module}
    for module in scan.modules:
        relative = relative_to(module.path, within)
        changed = lines.get(relative) if relative is not None else None
        if relative is None or not changed:
            continue
        spans: tuple[Span, ...] = ()
        if relative.endswith(".py"):
            try:
                spans = python_spans(Path(module.path).read_text(encoding="utf-8"), module.name)
            except OSError, UnicodeDecodeError:
                spans = ()
        held |= holders(changed, spans or scanned_spans(scan, module.name), module.name)
    return frozenset(held)
