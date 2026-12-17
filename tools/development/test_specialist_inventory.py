import sqlite3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from specialist_inventory import inventory


class InventoryTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.executescript("""
            CREATE TABLE notes(id INTEGER PRIMARY KEY, text TEXT NOT NULL);
            INSERT INTO notes VALUES(1,'private text');
            CREATE VIEW private_view AS SELECT text FROM notes;
            ATTACH DATABASE ':memory:' AS extra;
            CREATE TABLE extra.outside(id INTEGER);
        """)
        self.options = dict(source_id="example", tables=["notes", "private_view", "outside"])

    def test_scope_and_delta(self):
        base, report = inventory(self.db, version=1, count_rows=True, **self.options)
        self.assertEqual(report["unavailable"], ["outside", "private_view"])
        self.assertEqual(report["changed"]["notes"]["rows"], 1)
        self.assertNotIn("private text", str(base))
        self.assertFalse(self.db.in_transaction)
        self.db.execute("INSERT INTO notes VALUES(2,'another')")
        newer, changed = inventory(self.db, version=2, count_rows=True, previous=base, **self.options)
        self.assertTrue(self.db.in_transaction)
        self.assertEqual(changed["changed"]["notes"]["rows"], 2)
        _, unchanged = inventory(self.db, version=3, count_rows=True, previous=newer, **self.options)
        self.assertFalse(unchanged["changed"])
        with self.assertRaises(ValueError):
            inventory(self.db, version=1, count_rows=True, previous=base, **self.options)
        self.db.execute("DROP TABLE notes")
        _, removed = inventory(self.db, version=4, count_rows=True, previous=newer, **self.options)
        self.assertEqual(removed["removed"], ["notes"])

    def test_metadata_only_and_rejections(self):
        base, result = inventory(self.db, version=2, **self.options)
        self.assertNotIn("rows", result["changed"]["notes"])
        for override in ({"source_id": "other"}, {"version": 1}, {"count_rows": True},
                         {"tables": ["other"]}, {"tables": ["notes; DROP TABLE notes"]}):
            with self.subTest(override), self.assertRaises(ValueError):
                inventory(self.db, previous=base, **(self.options | {"version": 2} | override))

    def test_shadowed_pragma_is_not_executed(self):
        self.db.execute("CREATE TEMP VIEW pragma_table_xinfo AS SELECT text FROM notes")
        with self.assertRaisesRegex(ValueError, "shadowed"):
            inventory(self.db, version=1, **self.options)


if __name__ == "__main__":
    unittest.main()
