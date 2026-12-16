"""Exact-match patch: point the pinned Bing Ads source at the API sandbox.

The pinned airbyte/source-bing-ads 3.0.26 declarative manifest and its
``components.py`` hardcode the production Microsoft Advertising hosts and
expose no environment setting. Microsoft's sandbox serves the same REST paths
on ``*.api.sandbox.bingads.microsoft.com`` and accepts the universal sandbox
developer token, so this patch rewrites only those host literals.

OAuth stays on ``login.microsoftonline.com``, as the ``@patronage/microsoft-ads``
client also assumes. Neither has signed in to the sandbox yet, so that is
unverified until the sandbox run (#2499).

Usage: python patch-microsoft-ads-sandbox-hosts.py <integration_code dir>

The pinned image carries two byte-identical copies of each file: one in
``integration_code`` and one in ``integration_code/source_declarative_manifest``,
the package the connector's ``run.py`` loads. The patch rewrites every copy, so
no copy can keep a production host.

The script exits non-zero, and so fails the image build, when it finds no copy
of the manifest or the components module, or when any copy's host literal
counts differ from the pinned release. It checks every copy before it writes
any, so a failed build leaves no copy half-patched. Select it with the
Dockerfile.microsoft-ads build argument ``MICROSOFT_ADS_ENVIRONMENT=sandbox``.
"""

from pathlib import Path
import sys

PRODUCTION_SANDBOX_HOSTS = {
    "https://bulk.api.bingads.microsoft.com": "https://bulk.api.sandbox.bingads.microsoft.com",
    "https://campaign.api.bingads.microsoft.com": "https://campaign.api.sandbox.bingads.microsoft.com",
    "https://clientcenter.api.bingads.microsoft.com": "https://clientcenter.api.sandbox.bingads.microsoft.com",
    "https://reporting.api.bingads.microsoft.com": "https://reporting.api.sandbox.bingads.microsoft.com",
}

# Literal counts in each copy in the pinned 3.0.26 release, counted in the
# upstream connector source at dockerImageTag 3.0.26 on 2026-11-27 and held by
# the first sandbox image build on 2026-11-30 (#2622). A different count means
# the upstream text moved and this patch would silently miss a host.
EXPECTED_COUNTS = {
    "manifest.yaml": {
        "https://bulk.api.bingads.microsoft.com": 2,
        "https://campaign.api.bingads.microsoft.com": 3,
        "https://clientcenter.api.bingads.microsoft.com": 2,
        "https://reporting.api.bingads.microsoft.com": 2,
    },
    "components.py": {
        "https://bulk.api.bingads.microsoft.com": 0,
        "https://campaign.api.bingads.microsoft.com": 0,
        "https://clientcenter.api.bingads.microsoft.com": 0,
        "https://reporting.api.bingads.microsoft.com": 1,
    },
}


def patch_text(name: str, text: str, label: str = "") -> str:
    """Return the sandbox text or raise SystemExit on drift.

    ``label`` names the copy in the error, so a drifted copy is identifiable.
    """
    label = label or name
    expected = EXPECTED_COUNTS[name]
    for host, sandbox in PRODUCTION_SANDBOX_HOSTS.items():
        found = text.count(host)
        if found != expected[host]:
            raise SystemExit(
                f"patch-microsoft-ads-sandbox-hosts: {label} has {found} "
                f"{host} literals, expected {expected[host]}; upstream drifted"
            )
        text = text.replace(host, sandbox)
    if "api.bingads.microsoft.com" in text.replace("api.sandbox.bingads", ""):
        raise SystemExit(
            f"patch-microsoft-ads-sandbox-hosts: {label} still names a "
            "production API host after the rewrite; upstream drifted"
        )
    return text


def find_copies(root: Path, name: str) -> list[Path]:
    matches = sorted(
        path for path in root.rglob(name) if "site-packages" not in path.parts
    )
    if not matches:
        raise SystemExit(
            f"patch-microsoft-ads-sandbox-hosts: expected at least one {name} "
            f"under {root}, found none"
        )
    return matches


def main(argv: list[str]) -> None:
    if len(argv) != 2:
        raise SystemExit("usage: patch-microsoft-ads-sandbox-hosts.py <integration_code dir>")
    root = Path(argv[1])
    patched = [
        (path, patch_text(name, path.read_text(), str(path)))
        for name in EXPECTED_COUNTS
        for path in find_copies(root, name)
    ]
    for path, text in patched:
        path.write_text(text)
        print(f"patch-microsoft-ads-sandbox-hosts: patched {path}")


if __name__ == "__main__":
    main(sys.argv)
