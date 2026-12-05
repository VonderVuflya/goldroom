#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
    echo "Usage: $0 DEPENDENCY_DIRECTORY" >&2
    exit 2
fi
mkdir -p "$1"
cd "$1"
work=$(mktemp -d .fetch.XXXXXXXX)
trap 'rm -rf "$work"' EXIT HUP INT TERM

fetch() {
    curl --fail --location --silent --show-error --retry 2 "$1" -o "$work/$2"
    python3 - "$work/$2" "$3" <<'PY'
from hashlib import sha256
from pathlib import Path
import sys

actual = sha256(Path(sys.argv[1]).read_bytes()).hexdigest()
if actual != sys.argv[2]:
    raise SystemExit(f"SHA-256 mismatch for {sys.argv[1]}: {actual}")
PY
}
amxx=https://www.amxmodx.org/amxxdrop/1.10/amxmodx-1.10.0-git5490
fetch "$amxx-base-linux.tar.gz" amxx-base.tar.gz ca8aae6fa1c5fdd9951eb4aaececb4d3f48a72543a15d223176e6a0187079de0
fetch "$amxx-cstrike-linux.tar.gz" amxx-cstrike.tar.gz 22741b6ab71c059d9d674cce49c64a72f588fcd76c3db52e05b133ec28f1414c
fetch https://github.com/yapb/yapb/releases/download/4.4.957/yapb-4.4.957-linux.tar.xz \
    yapb.tar.xz 8c095ac89b9b2ccc70a66a71d608e1a570b5268c57c6083ced8c06161533a4b1
fetch https://yapb.jeefo.net/graph/de_dust2x2.graph \
    de_dust2x2.graph 38173ffcd1b1e4b65f29f767c92b6e6e780037368efbb7f960abfa22ee3a7a9e
python3 - "$work" <<'PY'
import gzip
import lzma
from pathlib import Path
from shutil import copyfileobj
import sys

root = Path(sys.argv[1])
with lzma.open(root / "yapb.tar.xz", "rb") as source, (root / "yapb.tar.gz").open("wb") as file:
    with gzip.GzipFile(filename="", fileobj=file, mode="wb", mtime=0) as target:
        copyfileobj(source, target)
PY
mv "$work/amxx-base.tar.gz" "$work/amxx-cstrike.tar.gz" "$work/yapb.tar.gz" "$work/de_dust2x2.graph" .
