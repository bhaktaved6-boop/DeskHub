"""
Build DeskHub for Android into android/build/DeskHub.apk, without Gradle.

It reuses the PC's interface (ui/) and plugins (plugins/), adds the phone bridge and
layout from android/web/, then runs the Android SDK tools directly:
aapt2 (resources) -> javac -> d8 (dex) -> zipalign -> apksigner.

    python android\\build.py            build the APK
    python android\\build.py --install  build, then install on the phone connected over USB
"""
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
OUT = HERE / "build"
SKIP_PLUGINS = {"canvas", "clipboard", "google-calendar"}  # Canvas token, clipboard and Google link stay on the PC

HOME = Path.home() / "Android"
SDK = Path(os.environ.get("ANDROID_HOME") or HOME / "sdk")
BT = SDK / "build-tools" / "34.0.0"
ANDROID_JAR = SDK / "platforms" / "android-34" / "android.jar"


def find_jdk():
    if os.environ.get("JAVA_HOME") and (Path(os.environ["JAVA_HOME"]) / "bin" / "javac.exe").exists():
        return Path(os.environ["JAVA_HOME"])
    for d in sorted(HOME.glob("jdk*"), reverse=True):
        if (d / "bin" / "javac.exe").exists():
            return d
    sys.exit("No JDK found. Expected one under " + str(HOME))


JDK = find_jdk()
ENV = dict(os.environ, JAVA_HOME=str(JDK), PATH=str(JDK / "bin") + os.pathsep + os.environ.get("PATH", ""))


def run(*args):
    args = [str(a) for a in args]
    r = subprocess.run(args, env=ENV, capture_output=True, text=True)
    if r.returncode != 0:
        print(r.stdout[-4000:], r.stderr[-4000:], sep="\n")
        sys.exit(f"Failed: {Path(args[0]).name}")
    return r.stdout


def tool(name):
    for ext in ("", ".exe", ".bat"):
        p = BT / (name + ext)
        if p.exists():
            return p
    sys.exit(f"Missing build tool {name} in {BT}")


# ------------------------------------------------------------------ assets
def build_assets(dst):
    ui = dst / "ui"
    ui.mkdir(parents=True)
    for name in ("app.js", "style.css"):
        shutil.copy2(ROOT / "ui" / name, ui / name)
    for f in (HERE / "web").iterdir():
        shutil.copy2(f, ui / f.name)

    html = (ROOT / "ui" / "index.html").read_text(encoding="utf-8")
    html, n1 = re.subn(r"<script>window\.__v[^\n]*?</script>",
                       '<link rel="stylesheet" href="style.css"><link rel="stylesheet" href="phone.css">', html)
    html, n2 = re.subn(r"<script>document\.write\('<script src=\"app\.js[^\n]*?</script>",
                       '<script src="bridge.js"></script><script src="app.js"></script>', html)
    if n1 != 1 or n2 != 1:
        sys.exit("ui/index.html changed shape: update build_assets() in android/build.py")
    html = re.sub(r'<meta name="viewport"[^>]*>', "", html)
    html = html.replace("<head>", '<head>\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no">', 1)
    (ui / "index.html").write_text(html, encoding="utf-8")

    plugins = []
    for folder in sorted((ROOT / "plugins").iterdir()):
        if not folder.is_dir() or folder.name in SKIP_PLUGINS or not (folder / "widget.js").exists():
            continue
        m = json.loads((folder / "manifest.json").read_text(encoding="utf-8")) if (folder / "manifest.json").exists() else {}
        read = lambda n: (folder / n).read_text(encoding="utf-8") if (folder / n).exists() else ""
        plugins.append({
            "id": folder.name, "name": m.get("name", folder.name), "description": m.get("description", ""),
            "icon": m.get("icon", "🧩"), "version": m.get("version", "1.0"), "column": m.get("column", "right"),
            "widget": read("widget.js"), "css": read("widget.css"), "error": "", "actions": [],
        })
    (dst / "plugins.json").write_text(json.dumps(plugins), encoding="utf-8")
    return len(plugins)


# ------------------------------------------------------------------ launcher icon
def build_icons(res):
    from PIL import Image, ImageDraw
    big = 768
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    for i in range(big // 2, 0, -1):  # violet radial-ish gradient
        t = i / (big / 2)
        col = (int(150 + 40 * (1 - t)), int(80 + 30 * (1 - t)), int(200 + 30 * (1 - t)), 255)
        d.ellipse([big / 2 - i, big / 2 - i, big / 2 + i, big / 2 + i], fill=col)
    c, r = big / 2, big * 0.30
    d.ellipse([c - r, c - r, c + r, c + r], outline=(255, 255, 255, 255), width=int(big * 0.045))
    w = int(big * 0.045)
    d.line([c, c, c, c - r * 0.62], fill=(255, 255, 255, 255), width=w)
    d.line([c, c, c + r * 0.48, c + r * 0.18], fill=(255, 255, 255, 255), width=w)
    d.ellipse([c - w * 0.8, c - w * 0.8, c + w * 0.8, c + w * 0.8], fill=(255, 255, 255, 255))
    for name, size in (("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)):
        folder = res / f"mipmap-{name}"
        folder.mkdir(parents=True)
        img.resize((size, size), Image.LANCZOS).save(folder / "ic_launcher.png")


# ------------------------------------------------------------------ build
def clear_readonly(fn, path, exc):
    """OneDrive marks synced folders read-only, which stops Windows deleting the old build."""
    if not isinstance(exc, PermissionError):
        raise exc
    os.chmod(path, stat.S_IWRITE)
    fn(path)


def main():
    for p in (ANDROID_JAR, BT):
        if not p.exists():
            sys.exit(f"Missing {p}. Install the Android SDK (platforms;android-34, build-tools;34.0.0).")
    if OUT.exists():
        shutil.rmtree(OUT, onexc=clear_readonly)
    OUT.mkdir()
    n = build_assets(OUT / "assets")
    build_icons(OUT / "icon-res")
    print(f"assets: interface + {n} plugins")

    aapt2 = tool("aapt2")
    run(aapt2, "compile", "--dir", HERE / "res", "-o", OUT / "res.zip")
    run(aapt2, "compile", "--dir", OUT / "icon-res", "-o", OUT / "icons.zip")
    (OUT / "gen").mkdir()
    run(aapt2, "link", "-I", ANDROID_JAR, "--manifest", HERE / "AndroidManifest.xml",
        "-A", OUT / "assets", "--java", OUT / "gen", "-o", OUT / "base.apk",
        "--min-sdk-version", "29", "--target-sdk-version", "34", OUT / "res.zip", OUT / "icons.zip")
    print("resources: linked")

    sources = [str(p) for p in (HERE / "src").rglob("*.java")] + [str(p) for p in (OUT / "gen").rglob("*.java")]
    (OUT / "classes").mkdir()
    run(JDK / "bin" / "javac.exe", "-source", "8", "-target", "8", "-bootclasspath", f"{ANDROID_JAR}{os.pathsep}{BT / 'core-lambda-stubs.jar'}",
        "-Xlint:-options", "-encoding", "UTF-8", "-d", OUT / "classes", *sources)
    classes = [str(p) for p in (OUT / "classes").rglob("*.class")]
    (OUT / "dex").mkdir()
    run(tool("d8"), "--release", "--min-api", "29", "--lib", ANDROID_JAR, "--output", OUT / "dex", *classes)
    print(f"code: {len(sources)} Java files -> classes.dex")

    shutil.copy2(OUT / "base.apk", OUT / "unaligned.apk")
    with zipfile.ZipFile(OUT / "unaligned.apk", "a", zipfile.ZIP_DEFLATED) as z:
        z.write(OUT / "dex" / "classes.dex", "classes.dex")
    run(tool("zipalign"), "-p", "-f", "4", OUT / "unaligned.apk", OUT / "aligned.apk")

    ks = HERE / "debug.keystore"
    if not ks.exists():
        run(JDK / "bin" / "keytool.exe", "-genkeypair", "-keystore", ks, "-storepass", "android", "-keypass", "android",
            "-alias", "deskhub", "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000",
            "-dname", "CN=DeskHub, O=DeskHub")
    apk = OUT / "DeskHub.apk"
    run(tool("apksigner"), "sign", "--ks", ks, "--ks-pass", "pass:android", "--key-pass", "pass:android",
        "--ks-key-alias", "deskhub", "--out", apk, OUT / "aligned.apk")
    run(tool("apksigner"), "verify", apk)
    version = re.search(r'versionName="([^"]+)"', (HERE / "AndroidManifest.xml").read_text(encoding="utf-8")).group(1)
    shutil.copyfile(apk, OUT / f"DeskHub-{version}.apk")  # the named copy that goes to Drive and releases
    print(f"built {apk} ({apk.stat().st_size // 1024} KB)")

    if "--install" in sys.argv:
        print(subprocess.run(["adb", "install", "-r", str(apk)], capture_output=True, text=True).stdout)


if __name__ == "__main__":
    main()
