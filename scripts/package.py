"""Build a Chrome Web Store ZIP without the unpacked development key."""
from pathlib import Path
import json
import zipfile

root = Path(__file__).resolve().parents[1]
ext = root / 'extension'
manifest = json.loads((ext / 'manifest.json').read_text())
manifest.pop('key')
out = root / 'dist' / ('tabtiller-' + manifest['version'] + '.zip')
out.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as package:
    package.writestr('manifest.json', json.dumps(manifest, indent=2))
    for name in ('icon.png', 'controls.js', 'i18n.js', 'panel.html', 'panel.css', 'panel.js', 'tasks.js', 'overlay.js', 'worker.js'):
        package.write(ext / name, name)
    for messages in sorted((ext / '_locales').glob('*/messages.json')):
        package.write(messages, messages.relative_to(ext))
print(out)
