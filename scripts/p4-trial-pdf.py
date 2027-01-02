#!/usr/bin/env python3
"""Render a local trial HTML to one A4 PDF without loading external resources.

Requires Python Playwright and its Chromium browser (or --chromium /path/to/chrome).
A one-page check is performed *after* printing, not by shrinking the document.
Only a successful one-page result is written, and existing files are never replaced.
"""
from __future__ import annotations

import argparse
import io
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

MAX_HTML_BYTES = 2_000_000


def read_html(path: Path) -> str:
    if not path.is_file():
        raise ValueError("ERR_PDF_INPUT")
    with path.open("rb") as stream:
        data = stream.read(MAX_HTML_BYTES + 1)
    if len(data) > MAX_HTML_BYTES:
        raise ValueError("ERR_PDF_INPUT_SIZE")
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError("ERR_PDF_ENCODING") from exc


def pdf_page_count(data: bytes) -> int:
    """Inspect the actual PDF, not an estimated HTML scroll height."""
    try:
        from pypdf import PdfReader
    except ImportError:
        PdfReader = None
    if PdfReader is not None:
        try:
            return len(PdfReader(io.BytesIO(data)).pages)
        except Exception as exc:
            raise ValueError("ERR_PDF_PARSE") from exc
    executable = shutil.which("pdfinfo")
    if not executable:
        raise ValueError("ERR_PDF_INSPECTOR_MISSING")
    with tempfile.NamedTemporaryFile(suffix=".pdf") as tmp:
        tmp.write(data)
        tmp.flush()
        try:
            result = subprocess.run(
                [executable, tmp.name], capture_output=True, text=True,
                check=True, timeout=15
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise ValueError("ERR_PDF_PARSE") from exc
    match = re.search(r"^Pages:\s+(\d+)\s*$", result.stdout, re.MULTILINE)
    if not match:
        raise ValueError("ERR_PDF_PARSE")
    return int(match.group(1))


def render_pdf(html: str, chromium: str | None = None) -> bytes:
    try:
        from playwright.sync_api import sync_playwright, Error as PlaywrightError
    except ImportError as exc:
        raise ValueError("ERR_PDF_PLAYWRIGHT_MISSING") from exc
    if chromium and not Path(chromium).is_file():
        raise ValueError("ERR_PDF_CHROMIUM_PATH")
    try:
        with sync_playwright() as playwright:
            options = {"headless": True, "args": ["--disable-gpu", "--disable-software-rasterizer"]}
            if chromium:
                options["executable_path"] = chromium
            browser = playwright.chromium.launch(**options)
            try:
                # Never run scripts or fetch remote fonts/images. The report must
                # embed any required assets (e.g., as data URIs).
                context = browser.new_context(
                    java_script_enabled=False, offline=True,
                    service_workers="block"
                )
                context.route("**/*", lambda route: route.abort())
                page = context.new_page()
                page.set_content(html, wait_until="load", timeout=15_000)
                page.emulate_media(media="print")
                data = page.pdf(format="A4", print_background=True, prefer_css_page_size=True)
                context.close()
            finally:
                browser.close()
    except PlaywrightError as exc:
        # Do not echo HTML, filenames, or browser diagnostics containing user data.
        raise ValueError("ERR_PDF_CHROMIUM_UNAVAILABLE") from exc
    return data


def run(input_path: Path, output_path: Path, chromium: str | None = None) -> None:
    if input_path.resolve() == output_path.resolve():
        raise ValueError("ERR_PDF_SAME_PATH")
    if output_path.exists():
        raise ValueError("ERR_PDF_OUTPUT_EXISTS")
    html = read_html(input_path)
    data = render_pdf(html, chromium)
    pages = pdf_page_count(data)
    if pages != 1:
        raise ValueError(f"ERR_PDF_PAGE_COUNT_{pages}")
    # Exclusive create closes the race with another process creating the output.
    try:
        fd = os.open(output_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError as exc:
        raise ValueError("ERR_PDF_OUTPUT_EXISTS") from exc
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
    except OSError:
        output_path.unlink(missing_ok=True)
        raise


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("html", type=Path, help="UTF-8 local HTML file")
    parser.add_argument("pdf", type=Path, help="new output PDF file")
    parser.add_argument("--chromium", help="optional Chromium executable path")
    args = parser.parse_args()
    try:
        run(args.html, args.pdf, args.chromium)
    except (OSError, ValueError) as exc:
        message = str(exc)
        code = message if re.fullmatch(r"ERR_PDF_[A-Z0-9_]+", message) else "ERR_PDF_IO"
        print(code, file=sys.stderr)
        return 1
    print("A4 PDF written; page count verified: 1")
    return 0


if __name__ == "__main__":
    sys.exit(main())
