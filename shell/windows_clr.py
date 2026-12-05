"""Share Python.NET's first initialization between WebView2 and the ring thread."""

from threading import Lock

from runtime_paths import FROZEN


_runtime_lock = Lock()


def load_clr():
    with _runtime_lock:
        if FROZEN:
            # Register the managed clr module before importing the frozen shim.
            from pythonnet import load

            load("netfx")
        import clr

        return clr
