"""Describe selected tables in an owner's already opened SQLite snapshot."""
from contextlib import contextmanager
import re


@contextmanager
def read_transaction(db):
    # The caller retains ownership of an existing transaction.
    started = not db.in_transaction
    if started:
        db.execute("BEGIN")
    try:
        yield
    finally:
        if started:
            db.rollback()


def inventory(db, *, source_id, version, tables, count_rows=False, previous=None):
    """Return (full checkpoint, compact report). No record values are returned.

    The owner verifies the source, version and permitted table list before
    handing over the connection. Checkpoints belong in that owner's workspace.
    """
    if not isinstance(source_id, str) or not source_id.strip() or type(version) is not int or version < 0:
        raise ValueError("a verified source and non-negative version are required")
    if isinstance(tables, str) or type(count_rows) is not bool:
        raise ValueError("provide a table list and a boolean count_rows")
    names = sorted(set(tables))
    if not 0 < len(names) <= 128 or any(
        not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", n) or n.lower().startswith("sqlite_")
        for n in names
    ):
        raise ValueError("invalid table selection")
    scope = {"format": 1, "source": source_id, "tables": names, "count_rows": count_rows}
    if previous is not None and (previous["scope"] != scope or previous["version"] > version):
        raise ValueError("checkpoint scope or revision mismatch")

    snapshot = {}
    with read_transaction(db):
        catalog = list(db.execute("PRAGMA table_list"))
        if not catalog or any(row[1].lower() == "pragma_table_xinfo" for row in catalog):
            raise ValueError("SQLite table metadata is unavailable or shadowed")
        ordinary = {name for schema, name, kind, *_ in catalog if schema == "main" and kind == "table"}
        selected = [name for name in names if name in ordinary]
        if selected:
            values = ",".join("(?)" for _ in selected)
            schema_query = f"""
                WITH selected(tbl) AS (VALUES {values})
                SELECT tbl, c.name, c.type, c."notnull", c.pk, c.hidden
                FROM selected CROSS JOIN pragma_table_xinfo(tbl, 'main') AS c
                ORDER BY tbl, c.cid
            """
            for table, column, declared, required, primary, hidden in db.execute(schema_query, selected):
                snapshot.setdefault(table, {"columns": []})["columns"].append(
                    [column, declared, required, primary, hidden])
        if count_rows and snapshot:
            # All interpolated names passed the identifier check above and
            # matched ordinary tables in main. Views and virtual tables are excluded.
            counts = " UNION ALL ".join(
                f"""SELECT '{name}', count(*) FROM main."{name}" """ for name in snapshot)
            for name, count in db.execute(counts):
                snapshot[name]["rows"] = count

    checkpoint = {"scope": scope, "version": version, "snapshot": snapshot}
    baseline = previous["snapshot"] if previous is not None else {}
    if previous is not None and previous["version"] == version and baseline != snapshot:
        raise ValueError("verified version changed in place")
    report = {"version": version,
              "changed": {name: row for name, row in snapshot.items() if row != baseline.get(name)},
              "removed": sorted(baseline.keys() - snapshot.keys()),
              "unavailable": sorted(set(names) - snapshot.keys())}
    return checkpoint, report
