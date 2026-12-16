"""Read Ozon placement workbooks from stdin. No files or network access."""
import datetime as dt
import io
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from decimal import Decimal

NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


def sheet(data):
    with zipfile.ZipFile(io.BytesIO(data)) as book:
        if sum(z.file_size for z in book.infolist()) > 64*1024*1024:
            raise ValueError("size")
        def xml(path):
            src = book.read(path)
            if b"<!DOCTYPE" in src or b"<!ENTITY" in src:
                raise ValueError("doctype")
            return ET.fromstring(src)
        strings = [''.join(x.itertext()) for x in xml('xl/sharedStrings.xml')] if 'xl/sharedStrings.xml' in book.namelist() else []
        for row in xml('xl/worksheets/sheet1.xml').iter(NS+'row'):
            values=[]
            for cell in row.findall(NS+'c'):
                if 'r' in cell.attrib:
                    pos=0
                    for letter in re.match('[A-Z]+',cell.get('r')).group():
                        pos=pos*26+ord(letter)-64
                    if pos>512 or pos<=len(values):
                        raise ValueError('column')
                    values.extend(['']*(pos-1-len(values)))
                value=cell.findtext(NS+'v','')
                if cell.get('t')=='s':
                    value=strings[int(value)]
                if cell.get('t')=='inlineStr':
                    value=''.join(cell.itertext())
                values.append(value.strip())
            yield values


def date(value):
    if re.fullmatch(r'\d{5}(?:\.0+)?',value):
        return dt.date(1899,12,30)+dt.timedelta(days=int(float(value)))
    if '.' in value:
        return dt.datetime.strptime(value,'%d.%m.%Y').date()
    return dt.date.fromisoformat(value)


def parse(mode,rows,start,end):
    table=iter(rows)
    header=next(r for r in table if 'SKU' in r)
    idx=header.index
    sku=idx('SKU')
    items={}
    if mode=='supplies':
        wh=idx('Склад поставки')
        expiry=idx('Дата окончания периода по поставкам')
        count=next(i for i,s in enumerate(header) if s.startswith('Остаток на складах на'))
        snapshot=date(re.search(r'\d{2}\.\d{2}\.\d{4}',header[count]).group())
        last=len(header)-1
        if last<=expiry or not header[last].startswith(str(end.day)+'.') and not header[last].startswith(f'{end.day:02}.'):
            raise ValueError('period')
    elif mode=='products':
        day=idx('Дата')
        paid=idx('Кол-во платных экземпляров')
        charge=idx('Начисленная стоимость размещения')
        warehouse=idx('Склад')
        snapshot=None
    else:
        raise ValueError("mode")
    for row in table:
        if len(row)<=sku or not row[sku].isdigit():
            continue
        key=row[sku]
        if mode=='supplies':
            item=items.setdefault(key,{'stock':None,'lots':[]})
            if row[count]:
                item['stock']=int(row[count])
                continue  # SKU subtotal may refer to a past supply
            if len(row)<=last or not row[last] or Decimal(row[last])<=0 or not row[expiry]:
                continue
            until=date(row[expiry])
            if until<snapshot:
                continue
            # The daily column is remaining allowance, not physical pieces.
            pair=[until.isoformat(),row[wh][:90]]
            if pair not in item['lots']:
                item['lots'].append(pair)
        else:
            at=date(row[day])
            if not start<=at<=end:
                raise ValueError('outside')
            snapshot=max(at,snapshot or at)
            item=items.setdefault(key,{'cents':0,'history':[]})
            cents=int(Decimal(row[charge])*100)
            qty=int(row[paid] or '0')
            item['cents']+=cents
            if cents or qty:
                item['history'].append([at.isoformat(),row[warehouse][:90],qty,cents])
    if not items or not snapshot:
        raise ValueError("empty")
    for item in items.values():
        if mode=='supplies':
            item['lots'].sort()
        else:
            item['history'].sort(reverse=True)
    return dict(at=snapshot.isoformat(),start=start.isoformat(),end=end.isoformat(),items=items)


if __name__=='__main__':
    try:
        mode,start,end=sys.argv[1:]
        data=sys.stdin.buffer.read(12000001)
        if len(data)>12000000:
            raise ValueError('large')
        print(json.dumps(parse(mode,sheet(data),date(start),date(end)),ensure_ascii=False))
    except Exception:
        sys.exit(1)
