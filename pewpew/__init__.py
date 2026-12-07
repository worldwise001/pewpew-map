"""pewpew: a live "pew pew" map of your network."""
import os
import sys

__version__ = "0.1.0"

# PEWPATH_DEV=../pewpath runs a pewpath checkout in place of the installed release. `uv run --with-editable ../pewpath` does
# not: the project's own environment holds a real pewpath directory, which Python finds before an editable install's hook.
_dev = os.environ.get("PEWPATH_DEV")
if _dev and os.path.isdir(os.path.join(_dev, "pewpath")):
    sys.path.insert(0, os.path.abspath(_dev))
