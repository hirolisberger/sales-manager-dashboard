"""Install a checksum-pinned actionlint under project .tools, never globally."""

import hashlib
import io
import platform
import tarfile
from pathlib import Path
from urllib.request import urlopen

VERSION = "1.7.12"
ARCHIVES = {
    ("Darwin", "arm64"): (
        "darwin_arm64",
        "aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f",
    ),
    ("Linux", "x86_64"): (
        "linux_amd64",
        "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8",
    ),
}


def main():
    key = (platform.system(), platform.machine())
    if key not in ARCHIVES:
        raise SystemExit("Supported: macOS arm64 or Linux x86_64")
    suffix, expected = ARCHIVES[key]
    url = f"https://github.com/rhysd/actionlint/releases/download/v{VERSION}/actionlint_{VERSION}_{suffix}.tar.gz"
    with urlopen(url, timeout=60) as response:
        archive = response.read(32 * 1024 * 1024)
    if hashlib.sha256(archive).hexdigest() != expected:
        raise SystemExit("actionlint checksum mismatch; no binary was installed")
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as bundle:
        member = bundle.getmember("actionlint")
        if not member.isfile() or member.size > 64 * 1024 * 1024:
            raise SystemExit("Invalid actionlint archive")
        stream = bundle.extractfile(member)
        if stream is None:
            raise SystemExit("Missing actionlint binary")
        binary = stream.read()
    destination = Path(__file__).resolve().parents[1] / ".tools/actionlint/actionlint"
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(binary)
    destination.chmod(0o700)
    print(f"Installed actionlint {VERSION}; archive SHA-256 verified")


if __name__ == "__main__":
    main()
