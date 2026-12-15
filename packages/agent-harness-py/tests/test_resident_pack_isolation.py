"""Building desktop packages must not run SDK log retention on a real profile."""

import os
from pathlib import Path

import pytest


@pytest.mark.parametrize("profile", [False, True])
def test_pack_isolates_sdk_storage_even_on_import_failure(tmp_path, monkeypatch, profile):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "integrations"))
    import pack_neko_resident as packer

    key = "NEKO_STORAGE_SELECTED_ROOT"
    if profile:
        monkeypatch.setenv(key, str(tmp_path))
    else:
        monkeypatch.delenv(key, raising=False)
    selected = os.environ.get(key)
    seen = []

    def sdk_entry(*args):
        root = Path(os.environ[key])
        assert root.is_dir() and root != tmp_path
        seen.append(root)
        raise ImportError("SDK unavailable")

    monkeypatch.setattr(packer, "_build", sdk_entry)
    with pytest.raises(ImportError, match="SDK unavailable"):
        packer.package(tmp_path, tmp_path, tmp_path)
    assert os.environ.get(key) == selected
    assert len(seen) == 1 and not seen[0].exists()
