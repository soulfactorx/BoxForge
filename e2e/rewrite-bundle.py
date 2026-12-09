# Makes a bundle look as if it came from Windows: its folders at WSL's
# /mnt/c/..., the containers' paths as C:\... (as Compose on Windows writes
# them). Used by the bundle tests: python3 rewrite-bundle.py in out dir win
import json
import sys
import zipfile

src, dst, local, win = sys.argv[1:5]
# "drop-compose": the project's Compose files left out, as a PC that
# couldn't read them left them.
drop = sys.argv[5:6] == ["drop-compose"]
wsl = "/mnt/" + win[0].lower() + win[2:].replace("\\", "/")
esc = json.dumps(win)[1:-1]
with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zout:
    for item in zin.infolist():
        data = zin.read(item.filename)
        if item.filename == "manifest.json":
            m = json.loads(data)
            for f in m.get("folders") or []:
                f["path"] = f["path"].replace(local, wsl, 1)
            if drop:
                m["folders"] = [f for f in m.get("folders") or [] if not f.get("compose")]
            data = json.dumps(m).encode()
        elif item.filename.endswith(".json"):
            data = data.decode().replace(local, esc).encode()
        zout.writestr(item, data)
