"""Verify an isolated SFTP staging directory, retain immutable packages, then atomically publish.

Runs on the Linux download host, using only Python's standard library. Never executes uploaded files.
"""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import sys


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def activate(root, token):
    if not re.fullmatch(r"[a-f0-9-]{36}", token):
        raise ValueError("Invalid deployment token")
    root = root.resolve(strict=True)
    if (root / ".incoming").is_symlink() or (root / "releases").is_symlink() or (root / "deployments").is_symlink():
        raise ValueError("Publishing directories cannot be symlinks")
    stage = root / ".incoming" / token
    if stage.is_symlink() or not stage.is_dir():
        raise ValueError("Missing isolated staging directory")
    inventory_path = stage / "release-inventory.json"
    if inventory_path.is_symlink():
        raise ValueError("Inventory must be a regular file")
    inventory = json.loads(inventory_path.read_text(encoding="utf-8"))
    version = inventory.get("version", "")
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("Invalid release version")
    files = inventory.get("files")
    if not isinstance(files, list) or not files:
        raise ValueError("Empty release inventory")
    expected = {"release-inventory.json"}
    for item in files:
        name = item.get("path", "")
        relative = PurePosixPath(name)
        if relative.is_absolute() or ".." in relative.parts or "\\" in name or not name or str(relative) != name:
            raise ValueError("Unsafe release path")
        path = stage / name
        if any(parent.is_symlink() for parent in [path, *path.parents] if parent != root.parent):
            raise ValueError("Symlinks are not publishing inputs")
        if name in expected or not path.is_file() or digest(path) != item.get("sha256"):
            raise ValueError("Missing, duplicate or corrupted release file: " + name)
        expected.add(name)
    actual = {str(path.relative_to(stage).as_posix()) for path in stage.rglob("*") if path.is_file()}
    if actual != expected:
        raise ValueError("Staging contains files outside the verified inventory")
    catalog = json.loads((stage / "downloads.json").read_text(encoding="utf-8"))
    if catalog.get("version") != version:
        raise ValueError("Catalog version differs from inventory")
    current = root / "current"
    if current.exists():
        existing_inventory = json.loads((current / "release-inventory.json").read_text(encoding="utf-8"))
        if existing_inventory == inventory:
            return {"status": "already-published", "version": version}
        if tuple(map(int, existing_inventory["version"].split("."))) >= tuple(map(int, version.split("."))):
            raise ValueError("A different release requires a strictly newer version")
    # Verify every immutable destination before making any visible changes.
    packages = [(stage / item["path"], root / item["path"]) for item in files if item["path"].startswith("releases/")]
    for source, destination in packages:
        if any(parent.is_symlink() for parent in destination.parents if parent != root):
            raise ValueError("Artifact destinations cannot follow symlinks")
        if not str(destination.relative_to(root)).replace("\\", "/").startswith("releases/" + version + "/"):
            raise ValueError("An artifact belongs to another version")
        if destination.exists() and (destination.is_symlink() or digest(destination) != digest(source)):
            raise ValueError("Refusing to overwrite immutable artifact: " + str(destination))
    for source, destination in packages:
        destination.parent.mkdir(parents=True, exist_ok=True)
        if not destination.exists():
            temporary = destination.with_name(destination.name + "." + token + ".tmp")
            shutil.copyfile(source, temporary)
            os.chmod(temporary, 0o644)
            os.replace(temporary, destination)
    deployment = root / "deployments" / (version + "-" + token)
    deployment.parent.mkdir(parents=True, exist_ok=True)
    os.rename(stage, deployment)
    for path in [deployment, *deployment.rglob("*")]:
        os.chmod(path, 0o755 if path.is_dir() else 0o644)
    next_link = root / (".current-" + token)
    next_link.symlink_to(deployment, target_is_directory=True)
    os.replace(next_link, current)
    return {"status": "published", "version": version, "deployment": str(deployment)}


if __name__ == "__main__":
    import fcntl
    publishing_root = Path("/srv/stella-download")
    if publishing_root.resolve(strict=True) != publishing_root:
        raise ValueError("Unexpected publishing root")
    # Serialize activation so two uploads cannot roll the current pointer backwards.
    with (publishing_root / ".publish.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        print(json.dumps(activate(publishing_root, sys.argv[1])))
