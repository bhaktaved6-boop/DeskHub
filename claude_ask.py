"""Asks Claude to reword a sentence the Tell DeskHub box doesn't understand.

The interface (ui/app.js) builds the request; this file keeps your Anthropic API key and
sends it. The key is encrypted with Windows DPAPI in data/claude.json, so only your
Windows account on this PC can read it. It never goes back to the interface, never syncs
to the phone, and nothing is sent to Anthropic until you add one.
"""
import base64
import ctypes
import ctypes.wintypes as wt
import json


# ---------------------------------------------------------------- the key (DPAPI)
class _Blob(ctypes.Structure):
    _fields_ = [("cbData", wt.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _dpapi(data, encrypt):
    crypt = ctypes.windll.crypt32
    src = _Blob(len(data), ctypes.cast(ctypes.create_string_buffer(data, len(data)), ctypes.POINTER(ctypes.c_char)))
    out = _Blob()
    fn = crypt.CryptProtectData if encrypt else crypt.CryptUnprotectData
    if not fn(ctypes.byref(src), None, None, None, None, 0, ctypes.byref(out)):
        raise OSError("Windows could not " + ("encrypt" if encrypt else "decrypt") + " the Claude key")
    try:
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(out.pbData)


class Claude:
    def __init__(self, path, log):
        self.path, self.log = path, log

    def _key(self):
        try:
            return _dpapi(base64.b64decode(json.loads(self.path.read_text(encoding="utf-8"))["secret"]), False).decode()
        except (OSError, ValueError, KeyError):
            return ""

    def status(self):
        key = self._key()
        return {"on": bool(key), "tail": key[-4:]}

    def set_key(self, key, model):
        """Check a key (a free request) and save it. An empty key forgets the saved one."""
        key = (key or "").strip()
        if not key:
            self.path.unlink(missing_ok=True)
            return {"ok": True}

        def check():
            _client(key).models.retrieve(model)
            self.path.write_text(json.dumps({"secret": base64.b64encode(_dpapi(key.encode(), True)).decode()}), encoding="utf-8")
            return {"ok": True}
        return self._try(check)

    def ask(self, request):
        """Send a Messages request whose answer is JSON. {"ok": True, "data": ...} or {"ok": False, "error": ...}."""
        key = self._key()
        if not key:
            return {"ok": False, "error": "Add your Claude API key in Settings first."}

        def send():
            r = _client(key).beta.messages.create(**request)
            if r.stop_reason != "end_turn":  # refusal, max_tokens, schema_enforcement_failed: no usable answer
                self.log("claude stopped early:", r.stop_reason, r._request_id)
                return {"ok": False, "error": "Claude couldn't answer that one. Try wording it differently."}
            text = next(b.text for b in reversed(r.content) if b.type == "text")
            return {"ok": True, "data": json.loads(text)}
        return self._try(send)

    def _try(self, fn):
        try:
            import anthropic
        except ImportError:
            return {"ok": False, "error": "The Claude library isn't installed. Run DeskHub setup again to add it."}
        try:
            return fn()
        except anthropic.AuthenticationError:
            error = "Anthropic didn't accept that API key."
        except anthropic.RateLimitError:
            error = "Claude is busy or you've hit your rate limit. Try again in a minute."
        except anthropic.APIStatusError as e:
            detail = e.body.get("error") if isinstance(e.body, dict) else None
            why = detail.get("message") if isinstance(detail, dict) else None
            error = f"Claude: {why or 'error ' + str(e.status_code)}"
        except anthropic.APIConnectionError:
            error = "Couldn't reach Claude. Check your internet connection."
        except Exception as e:
            self.log("claude request failed", repr(e))
            error = "Claude's answer couldn't be read. Try again."
        return {"ok": False, "error": error}


def _client(key):
    import anthropic
    return anthropic.Anthropic(api_key=key, timeout=30.0, max_retries=1)
