import argparse
import hashlib
import json
import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description="Build the Notion Clips extension ZIP.")
    parser.add_argument("--tag", help="Check the GitHub release tag against the manifest version.")
    args = parser.parse_args()

    manifest_path = ROOT / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    version = manifest["version"]
    if not re.fullmatch(r"(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){0,3}", version):
        parser.error(f"Invalid extension version: {version}")
    parts = [int(part) for part in version.split(".")]
    if not any(parts) or max(parts) > 65535:
        parser.error(f"Invalid extension version: {version}")
    if args.tag is not None and args.tag != f"v{version}":
        parser.error(f"Release tag must be v{version}, got {args.tag}")

    required = {
        manifest_path,
        ROOT / manifest["background"]["service_worker"],
        ROOT / manifest["action"]["default_popup"],
        ROOT / manifest["options_ui"]["page"],
        *(ROOT / icon for icon in manifest["icons"].values()),
    }
    for path in sorted(required):
        if not path.is_file() or not path.resolve().is_relative_to(ROOT):
            parser.error(f"Invalid manifest asset: {path}")

    files = required | set(ROOT.glob("*.js")) | set(ROOT.glob("*.css"))
    files.update([ROOT / "windows" / "Snip.cs", ROOT / "windows" / "install.ps1"])
    output = ROOT / "dist"
    output.mkdir(exist_ok=True)
    archive = output / "notion-clips.zip"
    with ZipFile(archive, "w") as package:
        for path in sorted(files):
            info = ZipInfo(path.relative_to(ROOT).as_posix())
            package.writestr(info, path.read_bytes(), compress_type=ZIP_DEFLATED)

    sha256 = hashlib.sha256(archive.read_bytes()).hexdigest()
    archive.with_suffix(".zip.sha256").write_text(f"{sha256}  {archive.name}\n", encoding="ascii", newline="\n")
    print(f"Built {archive.relative_to(ROOT)} for v{version} ({len(files)} files)")


if __name__ == "__main__":
    main()
