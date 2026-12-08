# Makes a bundle look as if it came from Windows: its folders at WSL's
# /mnt/c/..., the containers' paths as C:\... (as Compose on Windows writes
# them). Used by the bundle tests: python3 rewrite-bundle.py in out dir win
import json
import sys
import zipfile

src, dst, local, win = sys.argv[1:5]
wsl = "/mnt/" + win[0].lower() + win[2:].replace("\\", "/")
esc = json.dumps(win)[1:-1]
with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zout:
    for item in zin.infolist():
        data = zin.read(item.filename)
        if item.filename == "manifest.json":
            m = json.loads(data)
            for f in m.get("folders") or []:
                f["path"] = f["path"].replace(local, wsl, 1)
            data = json.dumps(m).encode()
        elif item.filename.endswith(".json"):
            data = data.decode().replace(local, esc).encode()
        zout.writestr(item, data)
