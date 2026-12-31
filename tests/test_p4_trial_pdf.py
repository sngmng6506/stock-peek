"""Offline tests: python3 -m unittest discover -s tests -p 'test_p4_trial_pdf.py'.

Set P4_TEST_CHROMIUM to an installed Chromium executable, or "bundled" to use
Playwright's installation, to include the real print-engine smoke test.
"""
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "p4-trial-pdf.py"
SPEC = importlib.util.spec_from_file_location("p4_trial_pdf", SCRIPT)
pdf = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(pdf)


def tiny_pdf(pages):
    # A valid minimal PDF with a page tree; avoids requiring a PDF writer library.
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>"]
    kids = b" ".join(f"{i + 3} 0 R".encode() for i in range(pages))
    objects.append(b"<< /Type /Pages /Kids [" + kids + b"] /Count " + str(pages).encode() + b" >>")
    objects += [b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] >>"] * pages
    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for i, obj in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode()
    for offset in offsets[1:]:
        out += f"{offset:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


class TrialPdfTest(unittest.TestCase):
    def test_actual_page_tree(self):
        self.assertEqual(pdf.pdf_page_count(tiny_pdf(1)), 1)
        self.assertEqual(pdf.pdf_page_count(tiny_pdf(2)), 2)

    def test_read_input_limit_and_encoding(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "in.html"
            p.write_bytes(b"\xff")
            with self.assertRaisesRegex(ValueError, "ERR_PDF_ENCODING"):
                pdf.read_html(p)
            p.write_bytes(b"x" * (pdf.MAX_HTML_BYTES + 1))
            with self.assertRaisesRegex(ValueError, "ERR_PDF_INPUT_SIZE"):
                pdf.read_html(p)

    def test_no_overwrite_or_multi_page(self):
        with tempfile.TemporaryDirectory() as d:
            src, out = Path(d) / "in.html", Path(d) / "out.pdf"
            src.write_text("<p>test</p>", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "ERR_PDF_SAME_PATH"):
                pdf.run(src, src)
            with patch.object(pdf, "render_pdf", return_value=tiny_pdf(2)):
                with self.assertRaisesRegex(ValueError, "ERR_PDF_PAGE_COUNT_2"):
                    pdf.run(src, out)
            self.assertFalse(out.exists())
            with patch.object(pdf, "render_pdf", return_value=tiny_pdf(1)):
                pdf.run(src, out)
            saved = out.read_bytes()
            with self.assertRaisesRegex(ValueError, "ERR_PDF_OUTPUT_EXISTS"):
                pdf.run(src, out)
            self.assertEqual(out.read_bytes(), saved)

    @unittest.skipUnless(os.environ.get("P4_TEST_CHROMIUM"), "requires Chromium")
    def test_chromium_prints_and_rejects_overflow(self):
        browser = os.environ["P4_TEST_CHROMIUM"]
        chromium = None if browser == "bundled" else browser
        with tempfile.TemporaryDirectory() as d:
            src, out = Path(d) / "in.html", Path(d) / "out.pdf"
            src.write_text("<style>@page{size:A4;margin:12mm}</style><p>Test</p>", encoding="utf-8")
            pdf.run(src, out, chromium)
            self.assertEqual(pdf.pdf_page_count(out.read_bytes()), 1)
            out.unlink()
            src.write_text("<p>One</p><p style='break-before:page'>Two</p>", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "ERR_PDF_PAGE_COUNT_2"):
                pdf.run(src, out, chromium)
            self.assertFalse(out.exists())


if __name__ == "__main__":
    unittest.main()
