"""Read the single-sheet text export produced by Compass. Never evaluate formulas."""
import io
import json
import re
import sys
import zipfile
import xml.etree.ElementTree as ET

with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as book:
    sheets = [f for f in book.infolist() if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", f.filename)]
    if len(sheets) != 1 or sheets[0].file_size > 32000000:
        raise ValueError("Expected one Compass sheet")
    xml = book.read(sheets[0])
    if b"<!DOCTYPE" in xml or b"<!ENTITY" in xml:
        raise ValueError("Unsupported XML")
    rows = []
    for i, row in enumerate(ET.fromstring(xml).find("{*}sheetData"), 1):
        values = []
        for j, cell in enumerate(row):
            if cell.get("r") != chr(65+j)+str(i) or cell.get("t") != "str" or cell.find("{*}f") is not None:
                raise ValueError("Unexpected cell type or missing field")
            values.append(cell.findtext("{*}v"))
        rows.append(values)
    print(json.dumps(rows, ensure_ascii=False))
