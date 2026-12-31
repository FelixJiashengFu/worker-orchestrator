"""Extract text from one stdin document. Never open paths or links named in it."""
import io
import re
import site
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree

MAX_TEXT = 100_000
MAX_XML = 8 * 1024 * 1024
MAX_PARTS = 400


def read_xml(archive, name):
    info = archive.getinfo(name)
    if info.file_size > MAX_XML:
        sys.exit(4)
    with archive.open(info) as xml:
        body = xml.read(MAX_XML + 1)
    if len(body) > MAX_XML or b"\0" in body or b"<!DOCTYPE" in body or b"<!ENTITY" in body:
        sys.exit(3)
    return ElementTree.fromstring(body.decode("utf-8-sig"))


def plain(node):
    return "".join(e.text or "" for e in node.iterfind(".//{*}t"))


def parts(archive, pattern):
    hits = [(int(match[1]), name) for name in archive.namelist()
            if (match := re.fullmatch(pattern, name))]
    if not hits or len(hits) > MAX_PARTS:
        sys.exit(3)
    return sorted(hits)


def office(data, kind):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        if sum(i.file_size for i in archive.infolist() if i.filename.endswith(".xml")) > 3 * MAX_XML:
            sys.exit(4)
        if kind == "docx":
            doc = read_xml(archive, "word/document.xml")
            yield from map(plain, doc.iterfind(".//{*}p"))
        elif kind == "pptx":
            for index, path in parts(archive, r"ppt/slides/slide(\d+)\.xml"):
                slide = read_xml(archive, path)
                lines = list(filter(None, map(plain, slide.iterfind(".//{*}p"))))
                if lines:
                    yield "Slide " + str(index)
                    yield from lines
        else:
            shared = []
            if "xl/sharedStrings.xml" in archive.namelist():
                xml = read_xml(archive, "xl/sharedStrings.xml")
                shared = list(map(plain, xml.iterfind(".//{*}si")))
            for index, path in parts(archive, r"xl/worksheets/sheet(\d+)\.xml"):
                sheet = read_xml(archive, path)
                for row in sheet.iterfind(".//{*}row"):
                    for cell in row.iterfind("{*}c"):
                        value = cell.findtext("{*}v", "")
                        if cell.get("t") == "s":
                            value = shared[int(value)]
                        if cell.get("t") == "inlineStr":
                            value = plain(cell)
                        if value:
                            yield "Sheet " + str(index) + " " + cell.get("r", "") + "\t" + value


def pdf(data):
    sys.path.append(site.getusersitepackages())
    try:
        import pymupdf
    except ImportError:
        try:
            import pypdf
        except ImportError:
            sys.exit(5)
        reader = pypdf.PdfReader(io.BytesIO(data))
        if reader.is_encrypted or len(reader.pages) > MAX_PARTS:
            sys.exit(3)
        for page in reader.pages:
            yield page.extract_text() or ""
    else:
        with pymupdf.open(stream=data, filetype="pdf") as document:
            if document.needs_pass or document.page_count > MAX_PARTS:
                sys.exit(3)
            for page in document:
                yield page.get_text()


def image_text(data, kind):
    sys.path.append(site.getusersitepackages())
    import pymupdf
    with pymupdf.open(stream=data, filetype=kind) as doc:
        page = doc[0]
        scale = min(2.5, 2400 / max(page.rect.width, page.rect.height))
        pixels = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
        tessdata = Path(__file__).resolve().parent / "ocr-data"
        encoded = pixels.pdfocr_tobytes(language="chi_sim+eng", tessdata=str(tessdata))
    with pymupdf.open(stream=encoded, filetype="pdf") as text:
        yield text[0].get_text()


def main():
    data = sys.stdin.buffer.read(6 * 1024 * 1024 + 1)
    kind = sys.argv[1]
    if kind in ("png", "jpeg", "jpg"):
        lines = image_text(data, kind)
    elif kind == "pdf":
        lines = pdf(data)
    else:
        lines = office(data, kind)
    content = []
    size = 0
    for line in lines:
        size += len(line) + 1
        if size > MAX_TEXT + 1:
            sys.exit(4)
        content.append(line)
    text = "\n".join(content).strip()
    if not text:
        sys.exit(6)
    sys.stdout.buffer.write(text.encode("utf-8"))


if __name__ == "__main__":
    main()
