"""Update only approved display names in one application checkout."""
import argparse
import json
from pathlib import Path
import re
import unicodedata

INITIAL = {"ja": "くらのえ", "en": "Kuranoe"}
STATE = ".brand-applied.json"
def name_pair(values):
    for value in values.values():
        if not isinstance(value, str) or not 1 <= len(value) <= 64 or value != value.strip():
            raise ValueError("Use 1–64 characters for each display name")
        if not all(unicodedata.category(c)[0] in "LMN" or c in " -・" for c in value):
            raise ValueError("Use letters, marks, digits, spaces, hyphens or ・")
    if set(values) != {"ja", "en"}:
        raise ValueError("Expected ja and en")
    return values


def plan(base, desired):
    repo = base.name
    rules = base / "brand-display-rules.json"
    files = json.loads(rules.read_text()) if rules.exists() else {}
    changes = {}
    state = base / STATE
    old = name_pair(json.loads(state.read_text())) if state.exists() else INITIAL
    for path, phrases in files.items():
        target = base / path
        original = target.read_bytes().decode()
        substitutions = {p.format(**old): p.format(**desired) for p in phrases}
        for needle in substitutions:
            if original.count(needle) != 1:
                raise ValueError(f"{repo}/{path}: expected exactly one {needle!r}")
        pattern = "|".join(map(re.escape, substitutions))
        updated = re.sub(pattern, lambda m: substitutions[m.group()], original)
        if updated != original:
            if path == "chatgpt-template.json":
                template = json.loads(updated)
                template["registrationVersion"] = str(int(template["registrationVersion"]) + 1)
                prefix, revision = template["version"].rsplit(".", 1)
                template["version"] = f"{prefix}.{int(revision) + 1}"
                updated = json.dumps(template, ensure_ascii=False, indent=2) + "\n"
            changes[target] = updated
    for target in sorted(base.glob('**/src/**/AndroidManifest.xml')) + sorted(base.glob('**/src/**/res/values*/*.xml')):
        if "src" not in target.parts or target.relative_to(base).as_posix() in files:
            continue
        if target.name != "AndroidManifest.xml" and not (
            target.parent.name.startswith("values") and target.parent.parent.name == "res"
        ):
            continue
        original = target.read_bytes().decode()
        # Only launcher and component labels. Never rename resource keys.
        phrase = re.compile(r'(android:label=")([^"@&<>]+)(")|(<string name="app_name">)([^<&]+)(</string>)')
        def display(match):
            prefix, label, suffix = match.groups()[:3] if match[1] else match.groups()[3:]
            for lang in ("ja", "en"):
                if label == old[lang] or label.startswith(old[lang] + " "):
                    return prefix + desired[lang] + label[len(old[lang]):] + suffix
            return match[0]
        updated = phrase.sub(display, original)
        if updated != original:
            changes[target] = updated
    if old != desired and (files or any(base in path.parents for path in changes)):
        changes[state] = json.dumps(desired, ensure_ascii=False, indent=2) + "\n"
    return changes

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("config", type=Path)
    parser.add_argument("checkout", type=Path)
    args = parser.parse_args()
    desired = name_pair(json.loads(args.config.read_text()))
    for path, updated in plan(args.checkout, desired).items():
        print(path.relative_to(args.checkout))
        path.write_bytes(updated.encode())
