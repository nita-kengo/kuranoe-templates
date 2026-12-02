"""Run from a checkout of kuranoe-templates: python3 install-review.py APP_REPOSITORY"""
import argparse
from pathlib import Path
import subprocess

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("repository", type=Path)
parser.add_argument("--branch", default="main")
args = parser.parse_args()
root = args.repository.resolve()
if not (root / ".git").exists():
    parser.error("Specify the root of an initialized app Git repository")
subprocess.run(["git", "check-ref-format", "--branch", args.branch], check=True)
source = Path(__file__).resolve().parent
workflow = root / ".github/workflows/kuranoe-spec-check.yml"
import json
content = (source / "kuranoe-spec-check.yml").read_text().replace(
    "branches: [main, master]", "branches: [" + json.dumps(args.branch) + "]"
) if args.branch not in ("main", "master") else (source / "kuranoe-spec-check.yml").read_text()
if workflow.exists() and workflow.read_text() != content:
    parser.error("Existing workflow differs. Review its changes before updating.")
workflow.parent.mkdir(parents=True, exist_ok=True)
workflow.write_text(content)
instructions = root / "AGENTS.md"
previous = instructions.read_text() if instructions.exists() else ""
if "kuranoe-templates" not in previous or "次回更新で確認" not in previous:
    with instructions.open("a") as handle:
        handle.write("\n\n" + (source / "AGENTS.md").read_text())
