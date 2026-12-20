"""Build a portable source archive without host settings or installed dependencies."""
import gzip
import hashlib
import json
from pathlib import Path
import re
import tarfile
import tempfile

root = Path(__file__).resolve().parent.parent
version = json.loads((root / 'package.json').read_bytes())['version']
if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version):
    raise ValueError('Check the release version')
name = 'StageTrellis-' + version
release = root / 'release'
release.mkdir(exist_ok=True)
output = release / (name + '-source.tar.gz')
files = [root / path for path in (
    'package.json', 'package-lock.json', 'README.md', 'HARDWARE-REHEARSAL.md',
    'desktop.js', 'make-icon.js', 'Start StageTrellis.bat', 'Start StageTrellis.command')]
for directory, extensions in {
    'build': 'js ico icns png py', 'server': 'js', 'public': 'js css html svg',
    'test': 'js', 'test/helpers': 'js', 'guide': 'html css js svg png mp4 txt'
}.items():
    for extension in extensions.split():
        files.extend((root / directory).glob('*.' + extension))

entries = {}
for file in sorted(files):
    if not file.is_file() or file.is_symlink() or file.resolve() != file or file.name.startswith('.'):
        raise ValueError(file)
    entries[name + '/' + file.relative_to(root).as_posix()] = file

with tempfile.TemporaryDirectory(dir=release) as temp:
    pending = Path(temp) / output.name
    with pending.open('wb') as stream, gzip.GzipFile(filename='', mode='wb', fileobj=stream, mtime=0) as gz:
        with tarfile.open(fileobj=gz, mode='w') as tar:
            for path, file in entries.items():
                info = tarfile.TarInfo(path)
                info.size = file.stat().st_size
                info.mode = 0o755 if path.endswith('.command') else 0o644
                with file.open('rb') as source:
                    tar.addfile(info, source)
    with tarfile.open(pending) as archive:
        if archive.getnames() != list(entries):
            raise ValueError('Archive file list changed')
        for member in archive:
            if not member.isfile() or archive.extractfile(member).read() != entries[member.name].read_bytes():
                raise ValueError(member.name)
            if member.name.endswith('.command') and not member.mode & 0o100:
                raise ValueError('Mac launcher lost its executable permission')
    pending.replace(output)
digest = hashlib.sha256(output.read_bytes()).hexdigest()
output.with_name(output.name + '.sha256').write_bytes((digest + '  ' + output.name + '\n').encode('ascii'))
print(len(entries), 'files verified', output.name, digest)
