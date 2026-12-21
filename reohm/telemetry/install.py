"""Install the pinned upstream Collector locally. No runtime downloads."""
import hashlib
from pathlib import Path
import shutil
import tarfile
import tempfile
import urllib.request

VERSION = '0.167.0'
SHA = 'ba39677e0979803ea29252961bc8ba502031aa84c9efa3b568eb8b62dffc0e40'
ROOT = Path(__file__).resolve().parents[1] / 'out/otel'
URL = f'https://github.com/open-telemetry/opentelemetry-collector-releases/releases/download/v{VERSION}/otelcol_{VERSION}_darwin_arm64.tar.gz'
if __name__ == '__main__':
    ROOT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
        archive = Path(tmp) / 'archive'
        with urllib.request.urlopen(URL,timeout=45) as response, archive.open('wb') as f:
            shutil.copyfileobj(response, f)
        if hashlib.sha256(archive.read_bytes()).hexdigest() != SHA:
            raise ValueError('Collector checksum mismatch')
        with tarfile.open(archive) as tar:
            exe = Path(tmp) / 'otelcol'
            with exe.open('wb') as dst:
                shutil.copyfileobj(tar.extractfile('otelcol'), dst)
            exe.chmod(0o755)
            exe.replace(ROOT/'otelcol')
