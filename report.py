"""Render a bounded, single-recipient table. Read stdin and write binary stdout only."""
import io
import json
import sys
import textwrap
from pathlib import Path


def workbook(matrix, widths):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter
    book = Workbook()
    sheet = book.active
    sheet.title = 'Report'
    sheet.freeze_panes = 'A2'
    sheet.sheet_view.showGridLines = False
    for col, width in enumerate(widths, 1):
        sheet.column_dimensions[get_column_letter(col)].width = width + 5
    for index, row in enumerate(matrix, 1):
        lines = 1
        for col, value in enumerate(row, 1):
            cell = sheet.cell(index, col, value)
            if isinstance(value, str):
                cell.data_type = 's'  # Never interpret customer text as formulas.
            lines = max(lines, len(textwrap.wrap(str(value), widths[col-1])))
            cell.font = Font(name='Calibri', bold=index == 1, color='FFFFFF' if index == 1 else '163D40')
            cell.fill = PatternFill('solid', fgColor='126556' if index == 1 else ('EAF6F3' if index % 2 == 0 else 'FFFFFF'))
            cell.alignment = Alignment(wrap_text=True, vertical='center')
        sheet.row_dimensions[index].height = min(400, 18 * lines + 10)
    sheet.auto_filter.ref = sheet.dimensions
    output = io.BytesIO()
    book.save(output)
    return output.getvalue()


def picture(matrix, widths, title, fmt):
    from PIL import Image, ImageDraw, ImageFont
    root = Path('/usr/share/fonts/truetype/dejavu')
    regular = ImageFont.truetype(str(root / 'DejaVuSansMono.ttf'), 18)
    bold = ImageFont.truetype(str(root / 'DejaVuSansMono-Bold.ttf'), 18)
    sizes = [w * 11 + 32 for w in widths]
    width = max(680, sum(sizes) + 48)
    if bold.getlength(title) > width - 70:
        width = int(bold.getlength(title)) + 80
    sizes[-1] += width - 48 - sum(sizes)
    rows = []
    height = 76
    for row in matrix:
        lines = [textwrap.wrap(str(v), w) or [''] for v, w in zip(row, widths)]
        h = 24 * max(map(len, lines)) + 22
        rows.append((lines, h))
        height += h
    if width > 3600 or height > 5000 or width * height > 6000000:
        raise ValueError('Choose XLSX for a large table')
    image = Image.new('RGB', (width, height + 24), '#ffffff')
    draw = ImageDraw.Draw(image)
    draw.text((26, 25), title, font=bold, fill='#123c38')
    y = 76
    for index, (row, h) in enumerate(rows):
        fill = '#126556' if not index else ('#eaf6f3' if index % 2 else '#f7faf9')
        draw.rectangle((24, y, width - 24, y + h), fill=fill)
        x = 24
        for lines, size in zip(row, sizes):
            for n, line in enumerate(lines):
                draw.text((x + 14, y + 10 + n * 24), line, font=regular if index else bold,
                          fill='#163d40' if index else 'white')
            x += size
        y += h
    output = io.BytesIO()
    image.save(output, format=fmt.upper(), resolution=160, quality=94)
    return output.getvalue()


if __name__ == '__main__':
    payload = json.load(sys.stdin)
    table = [payload['headers'], *payload['rows']]
    widths = [max(8, min(30, max(len(str(v)) for v in col))) for col in zip(*table)]
    data = workbook(table, widths) if payload['format'] == 'xlsx' else picture(
        table, widths, payload['title'], payload['format'])
    sys.stdout.buffer.write(data)
