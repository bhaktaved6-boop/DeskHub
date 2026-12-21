"""Helper: prints {path: png-data-url} for the paths given as JSON on stdin.
Runs in its own process so Qt icon loading never blocks the widget."""
import base64
import json
import sys

from PyQt6.QtCore import QBuffer, QFileInfo, QIODevice, QSize, Qt
from PyQt6.QtGui import QImage, QPixmap
from PyQt6.QtWidgets import QApplication, QFileIconProvider

import os
import re


def icon_source(path):
    """Use the real target / icon file so we get a clean, arrow-free icon."""
    low = path.lower()
    if low.endswith(".url"):
        try:
            text = open(path, encoding="utf-8", errors="ignore").read()
            m = re.search(r"^IconFile=(.+)$", text, re.M)
            if m and os.path.exists(m.group(1).strip()):
                return m.group(1).strip()
        except OSError:
            pass
    elif low.endswith(".lnk"):
        target = QFileInfo(path).symLinkTarget()
        if target and os.path.exists(target):
            return target
    return path


app = QApplication(sys.argv[:1])
provider = QFileIconProvider()
out = {}
for path in json.loads(sys.stdin.buffer.read().decode("utf-8-sig")):
    try:
        icon = provider.icon(QFileInfo(icon_source(path)))
        pm = icon.pixmap(QSize(256, 256))
        if pm.isNull():
            continue
        # Windows pads small icons into the top-left of a 256px canvas: trim it.
        img = pm.toImage().convertToFormat(QImage.Format.Format_ARGB32)
        w, h, bpl = img.width(), img.height(), img.bytesPerLine()
        raw = bytes(img.constBits().asarray(bpl * h))
        top = bottom = left = right = None
        for y in range(h):
            alpha = raw[y * bpl + 3 : y * bpl + w * 4 : 4]
            s = alpha.lstrip(b"\x00")
            if not s:
                continue
            l = len(alpha) - len(s)
            r = len(alpha.rstrip(b"\x00")) - 1
            top = y if top is None else top
            bottom = y
            left = l if left is None else min(left, l)
            right = r if right is None else max(right, r)
        if top is not None:
            side = max(right - left, bottom - top) + 1
            img = img.copy(left, top, side, side)
        if img.width() > 96:
            img = img.scaled(96, 96, Qt.AspectRatioMode.KeepAspectRatio, Qt.TransformationMode.SmoothTransformation)
        pm = QPixmap.fromImage(img)
        buf = QBuffer()
        buf.open(QIODevice.OpenModeFlag.WriteOnly)
        pm.save(buf, "PNG")
        out[path] = "data:image/png;base64," + base64.b64encode(bytes(buf.data())).decode()
    except Exception:
        pass
sys.stdout.write(json.dumps(out))
