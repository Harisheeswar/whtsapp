from report import workbook, picture
from openpyxl import load_workbook
from PIL import Image
import io
rows = [['Invoice','Party','Product','Qty','Free','Value']]
rows += [['000'+str(i),'Example '+str(i),'=1+1',-i,-1,-250*i] for i in range(1,7)]
widths = [12,16,16,8,8,10]
sheet = load_workbook(io.BytesIO(workbook(rows,widths))).active
assert list(sheet.values) == list(map(tuple,rows))
assert sheet['C2'].data_type == 's'
assert sheet['D2'].data_type == 'n'
assert sheet.auto_filter.ref == 'A1:F7'
img = Image.open(io.BytesIO(picture(rows,widths,'Example returns','png')))
img.verify()
assert picture(rows,widths,'Example returns','pdf').startswith(b'%PDF-')
print('Report workbook values, types and image checks passed')
