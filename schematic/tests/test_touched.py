from schematic.touched import FileLines, Span, holders, parse_diff, python_spans

DIFF = """diff --git a/src/shop/store.py b/src/shop/store.py
index 1111111..2222222 100644
--- a/src/shop/store.py
+++ b/src/shop/store.py
@@ -4,0 +5,2 @@ from shop.ports import Clock
+LIMIT = 100
+
@@ -20 +22 @@ class MemoryOrders:
-            raise EmptyItemError("an order needs an item")
+            raise EmptyItemError("an order needs an item to place")
@@ -30,2 +31,0 @@ class MemoryOrders:
-        x = 1
-        y = 2
diff --git a/src/shop/old.py b/src/shop/new.py
similarity index 90%
rename from src/shop/old.py
rename to src/shop/new.py
--- a/src/shop/old.py
+++ b/src/shop/new.py
@@ -3 +3 @@
-a = 1
+a = 2
diff --git a/src/shop/added.py b/src/shop/added.py
new file mode 100644
--- /dev/null
+++ b/src/shop/added.py
@@ -0,0 +1,2 @@
+def hello() -> None:
+    pass
diff --git "a/src/shop/odd \\"name\\".py" "b/src/shop/odd \\"name\\".py"
--- "a/src/shop/odd \\"name\\".py"
+++ "b/src/shop/odd \\"name\\".py"
@@ -1 +1 @@
-a = 1
+a = 2
"""


def test_a_diff_gives_the_lines_each_file_lost_and_gained_by_their_paths_on_each_side() -> None:
    assert parse_diff(DIFF) == (
        FileLines(
            base_path="src/shop/store.py",
            head_path="src/shop/store.py",
            base=frozenset({20, 30, 31}),
            head=frozenset({5, 6, 22}),
        ),
        FileLines(base_path="src/shop/old.py", head_path="src/shop/new.py", base=frozenset({3}), head=frozenset({3})),
        FileLines(base_path=None, head_path="src/shop/added.py", base=frozenset(), head=frozenset({1, 2})),
        FileLines(
            base_path='src/shop/odd "name".py',
            head_path='src/shop/odd "name".py',
            base=frozenset({1}),
            head=frozenset({1}),
        ),
    )


MODULE = '''import functools

LIMIT = 100


class Orders:
    """Orders kept."""

    size: int = 0

    @functools.cache
    def place(self, item: str) -> int:
        def inner() -> int:
            return 1

        return inner()


def total() -> int:
    return LIMIT
'''


def test_a_python_module_s_functions_and_classes_take_their_lines_decorators_included() -> None:
    assert python_spans(MODULE, "shop.store") == (
        Span(name="shop.store.Orders", line=6, end=16, function=False),
        Span(name="shop.store.Orders.place", line=11, end=16, function=True),
        Span(name="shop.store.total", line=19, end=20, function=True),
    )
    assert python_spans("def broken(:\n", "shop.store") == ()


def test_each_changed_line_is_held_by_what_is_around_it_and_always_by_its_module() -> None:
    spans = python_spans(MODULE, "shop.store")
    # A decorator is the method's, and a function inside a method is the method's own code.
    assert holders([11, 14], spans, "shop.store") == {"shop.store", "shop.store.Orders", "shop.store.Orders.place"}
    # A field is the class's own code; a constant the module's.
    assert holders([9], spans, "shop.store") == {"shop.store", "shop.store.Orders", "shop.store.Orders.<module>"}
    assert holders([3], spans, "shop.store") == {"shop.store", "shop.store.<module>"}
    assert holders([20], spans, "shop.store") == {"shop.store", "shop.store.total"}
