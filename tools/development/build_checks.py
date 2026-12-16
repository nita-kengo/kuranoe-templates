"""Share exact build/test steps across workflows without changing their jobs.

This is a byte-preserving source generator, not a YAML interpreter or CI runner.
Use reviewed private inputs only. No workflow contents are executed or logged.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys


MARK = b"      # @shared-build-checks@"
BLOCK = "checks.steps"
INDEX = "checks.json"


def need(condition):
    if not condition:
        raise ValueError("workflow or checks do not match")


def read(path):
    need(not path.is_symlink() and path.is_file())
    data = path.read_bytes()
    data.decode("utf-8")
    need(data and b"\x00" not in data and b"\r" not in data.replace(b"\r\n", b""))
    return data


def validate(job, count, names):
    need(re.fullmatch(r"[A-Za-z_][A-Za-z0-9_-]*", job))
    need(type(count) is int and count > 0)
    need(isinstance(names, list) and len(names) >= 2)
    need(all(re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*\.ya?ml", n) for n in names))
    need(len(set(n.lower() for n in names)) == len(names))


def cut(data, job, first, count):
    """Accept only complete steps in conventional two-space Actions jobs."""
    need(MARK not in data)
    lines = data.splitlines(keepends=True)
    need(0 < first <= len(lines))
    # Verify the ancestry of the selected line, not just its indentation.
    parent = []
    for line in lines[:first - 1]:
        if not line.strip() or line.lstrip().startswith(b"#"):
            continue
        indent = len(line) - len(line.lstrip(b" "))
        while parent and parent[-1][0] >= indent:
            parent.pop()
        parent.append((indent, line.strip()))
    need([v for v in parent if v[0] < 6] ==
         [(0, b"jobs:"), (2, job.encode() + b":"), (4, b"steps:")])
    start = first - 1
    found = 0
    stop = start
    for line in lines[start:]:
        if line.startswith(b"      - "):
            if found == count:
                break
            found += 1
        elif line.strip() and not line.startswith(b"        "):
            need(not line.startswith(b"      "))
            break
        need(found > 0)
        stop += 1
    need(found == count)
    block = b"".join(lines[start:stop])
    eol = b"\r\n" if lines[start].endswith(b"\r\n") else b"\n"
    template = b"".join(lines[:start]) + MARK + eol + b"".join(lines[stop:])
    return block, template


def expand(template, block, job, count):
    lines = template.splitlines(keepends=True)
    marks = [i for i, line in enumerate(lines) if line.rstrip(b"\r\n") == MARK]
    need(len(marks) == template.count(MARK) == 1)
    i, = marks
    lines[i] = block
    data = b"".join(lines)
    # An edit cannot spill into another job, absorb a neighbouring step or
    # silently drop a check. Job conditions and timeouts remain in the YAML.
    need(cut(data, job, i + 1, count) == (block, template))
    return data


def write_new(out, files):
    out.mkdir(mode=0o700, exist_ok=False)
    for name, data in files.items():
        path = out / name
        with path.open("xb") as target:
            target.write(data)
        need(read(path) == data)


def split(at, job, count, out):
    names = [path.name for path, _ in at]
    validate(job, count, names)
    parts = {}
    for path, first in at:
        data = read(path)
        block, template = cut(data, job, first, count)
        need(parts.setdefault(BLOCK, block) == block)
        need(expand(template, block, job, count) == data)
        parts[path.name + ".in"] = template
    spec = dict(schema=1, job=job, steps=count, files=names)
    parts[INDEX] = (json.dumps(spec, separators=(",", ":")) + "\n").encode()
    write_new(out, parts)
    return summary("split", spec, block)


def summary(action, spec, block):
    return dict(action=action, workflows=len(spec["files"]), steps=spec["steps"],
                shared_bytes=len(block), sha256=hashlib.sha256(block).hexdigest())


def process(parts, *, workflows=None, out=None):
    need((workflows is None) != (out is None) and not parts.is_symlink())
    spec = json.loads(read(parts / INDEX))
    need(set(spec) == {"schema", "job", "steps", "files"} and
         type(spec["schema"]) is int and spec["schema"] == 1)
    job, count, names = spec["job"], spec["steps"], spec["files"]
    validate(job, count, names)
    need({p.name for p in parts.iterdir()} == {INDEX, BLOCK, *(n + ".in" for n in names)})
    block = read(parts / BLOCK)
    generated = {n: expand(read(parts / (n + ".in")), block, job, count) for n in names}
    if workflows is not None:
        need(not workflows.is_symlink())
        for name, data in generated.items():
            need(read(workflows / name) == data)
        return summary("checked", spec, block)
    write_new(out, generated)
    return summary("rendered", spec, block)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cmds = cli.add_subparsers(dest="mode", required=True)
    init = cmds.add_parser("split")
    init.add_argument("--at", nargs=2, action="append", metavar=("FILE", "FIRST_LINE"), required=True)
    init.add_argument("--job", required=True)
    init.add_argument("--steps", type=int, required=True)
    init.add_argument("--out", type=Path, required=True)
    for mode, arg in [("check", "--workflows"), ("render", "--out")]:
        sub = cmds.add_parser(mode)
        sub.add_argument("--parts", type=Path, required=True)
        sub.add_argument(arg, type=Path, required=True)
    args = cli.parse_args()
    try:
        if args.mode == "split":
            result = split([(Path(a), int(b)) for a, b in args.at], args.job, args.steps, args.out)
        elif args.mode == "check":
            result = process(args.parts, workflows=args.workflows)
        else:
            result = process(args.parts, out=args.out)
    except (ValueError, OSError, TypeError, KeyError, RecursionError):
        print('{"error":"check workflow layout, step equality, inputs and fresh output"}', file=sys.stderr)
        return 1
    print(json.dumps(result, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
