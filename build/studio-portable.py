"""Bundle the tested app archive beside the unchanged Darwin ARM64 Electron distribution."""
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import hashlib
import json
import plistlib
import stat
import sys
import tempfile

root = Path(__file__).resolve().parent.parent
release = root / 'release'
runtime = Path(sys.argv[1])
resources = Path(sys.argv[2]) if len(sys.argv)>2 else release / 'win-unpacked/resources'
version = json.loads((root / 'package.json').read_bytes())['version']
electron = root / 'node_modules/electron'
runtime_version = json.loads((electron / 'package.json').read_bytes())['version']
runtime_name = f'electron-v{runtime_version}-darwin-arm64.zip'
checksums = json.loads((electron / 'checksums.json').read_bytes())
if hashlib.sha256(runtime.read_bytes()).hexdigest() != checksums[runtime_name]:
    raise ValueError('Expected the official ' + runtime_name)

prefix = 'StageTrellis Mac Studio/'
output = release / f'StageTrellis-{version}-Mac-Studio-arm64.zip'
launcher = b"""#!/bin/bash
set -eu
cd "$(dirname "$0")"
exec "$PWD/Runtime/Electron.app/Contents/MacOS/Electron" "$PWD/Runtime/app.asar"
"""
diagnostic = b"""#!/bin/bash
set -eu
cd "$(dirname "$0")/../Runtime"
echo "Checking StageTrellis with temporary settings. The app will open and quit three times."
ELECTRON_RUN_AS_NODE=1 "$PWD/Electron.app/Contents/MacOS/Electron" "$PWD/check/test/packaged-startup.js" --portable "$PWD/app.asar"
echo "Testing the desk with a simulated switcher. This may take a few minutes."
"$PWD/Electron.app/Contents/MacOS/Electron" "$PWD/check/test/desktop-smoke.js" --studio-check
echo "StageTrellis startup and simulated desk checks passed."
"""
readme = f"""StageTrellis {version} | Mac Studio | Apple Silicon

Requires macOS 13 or later and an M-series chip. This is a portable beta.
Extract the entire ZIP with Archive Utility. Keep Runtime beside the launcher.
Move the folder to a local writable location and double-click Start StageTrellis.command.
The launcher opens Terminal. Leave it open until you quit from StageTrellis.
No separate Node.js install is required. Do not open Electron.app by itself.

The bundled runtime may appear as Electron in macOS permission prompts.
Allow camera access for capture and local network access for switcher discovery.
If discovery is unavailable, enter the ATEM address in Guided setup.
Use Virtual switcher for rehearsal. Check all outputs off air before a show.
Use Quit to stop the app. Closing the last window leaves the Mac app running.

The launcher is unsigned. If macOS blocks it, leave the security settings in
place and use a trusted, approved build. This package has not been run on a Mac.

Optional startup test
Quit StageTrellis first. Open Diagnostics/Check StageTrellis.command.
It launches and closes the app three times with temporary settings and no
automatic switcher connection. It then runs the controls with simulated devices.
Look for "StageTrellis startup and simulated desk checks passed" in Terminal.
This does not test cameras or live equipment.
""".encode()

def add(z, name, data, mode=0o644):
    info = ZipInfo(prefix + name)
    info.create_system = 3
    info.external_attr = (stat.S_IFREG | mode) << 16
    z.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=3)

def check_arm64(data, name):
    if data[:8] != bytes.fromhex('cffaedfe0c000001'):
        raise ValueError('Expected ARM64 Mach-O in ' + name)

archive = resources / 'app.asar'
native = resources / 'app.asar.unpacked'
binding = next(native.rglob('freetype2-darwin-arm64/*.node'))
files = [archive] + [f for f in native.rglob('*') if f.is_file() and
    ('prebuilds' not in f.parts or 'freetype2-darwin-arm64' in f.parts)]
with tempfile.TemporaryDirectory(dir=release) as work, ZipFile(runtime) as src:
    pending = Path(work) / output.name
    with ZipFile(pending,'w') as z:
        add(z,'Start StageTrellis.command',launcher,0o755)
        add(z,'Diagnostics/Check StageTrellis.command',diagnostic,0o755)
        for script in ['package.json','build/native-packages.js','test/packaged-startup.js',
                       'test/desktop-smoke.js','test/helpers/fake-atem.js','test/helpers/operator-controls.js']:
            add(z,'Runtime/check/'+script,(root/script).read_bytes())
        add(z,'Read me.txt',readme)
        for original in src.infolist():
            # Preserve Unix file modes and symbolic links inside the signed runtime.
            info = ZipInfo(prefix+'Runtime/'+original.filename,original.date_time)
            info.create_system=original.create_system
            info.external_attr=original.external_attr
            z.writestr(info,src.read(original),compress_type=original.compress_type,compresslevel=3)
        for file in files:
            add(z,'Runtime/'+file.relative_to(resources).as_posix(),file.read_bytes(),
                0o755 if file.suffix=='.node' else 0o644)
    with ZipFile(pending) as z:
        if z.testzip() is not None:
            raise ValueError('Package integrity failure')
        for original in src.infolist():
            copy=z.getinfo(prefix+'Runtime/'+original.filename)
            if copy.external_attr!=original.external_attr or z.read(copy)!=src.read(original):
                raise ValueError(original.filename)
        for file in files:
            if z.read(prefix+'Runtime/'+file.relative_to(resources).as_posix())!=file.read_bytes():
                raise ValueError(file)
        app=prefix+'Runtime/Electron.app/Contents/'
        info=plistlib.loads(z.read(app+'Info.plist'))
        if 'NSCameraUsageDescription' not in info or info['LSMinimumSystemVersion']!='13.0':
            raise ValueError('Check camera permissions and minimum macOS version')
        binary=app+'MacOS/Electron'
        check_arm64(z.read(binary),binary)
        check_arm64(z.read(prefix+'Runtime/'+binding.relative_to(resources).as_posix()),binding.name)
        for path in [binary,prefix+'Start StageTrellis.command',prefix+'Diagnostics/Check StageTrellis.command']:
            if not z.getinfo(path).external_attr >> 16 & stat.S_IXUSR:
                raise ValueError('Missing executable bit on '+path)
        print(len(z.infolist()),'entries checked, Apple Silicon runtime and FreeType verified')
    pending.replace(output)
digest=hashlib.sha256(output.read_bytes()).hexdigest()
output.with_name(output.name+'.sha256').write_bytes((digest+'  '+output.name+'\n').encode())
print(output.name,digest)
