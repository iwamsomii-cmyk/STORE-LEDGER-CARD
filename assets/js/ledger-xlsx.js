/* Minimal XLSX writer (no dependencies) for the GPSA STORES LEDGER. Works in browser and Node. */
(function (root) {
  const enc = new TextEncoder();
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // ---------- ZIP (store, no compression) ----------
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = d => { let c = 0xFFFFFFFF; for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  function zip(files) {
    const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1, DOS_TIME = 0;
    const chunks = [], central = []; let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name), data = f.data, raw = f.raw || f.data, method = f.raw ? 8 : 0, crc = crc32(raw);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, method, true);
      lh.setUint16(10, DOS_TIME, true); lh.setUint16(12, DOS_DATE, true); lh.setUint32(14, crc, true);
      lh.setUint32(18, data.length, true); lh.setUint32(22, raw.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
      chunks.push(new Uint8Array(lh.buffer), name, data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, method, true);
      ch.setUint16(12, DOS_TIME, true); ch.setUint16(14, DOS_DATE, true); ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true); ch.setUint32(24, raw.length, true); ch.setUint16(28, name.length, true);
      ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + data.length;
    }
    let cdSize = 0; for (const c of central) cdSize += c.length;
    const eo = new DataView(new ArrayBuffer(22));
    eo.setUint32(0, 0x06054b50, true); eo.setUint16(8, files.length, true); eo.setUint16(10, files.length, true);
    eo.setUint32(12, cdSize, true); eo.setUint32(16, offset, true);
    const all = [...chunks, ...central, new Uint8Array(eo.buffer)];
    let total = 0; for (const a of all) total += a.length;
    const out = new Uint8Array(total); let p = 0; for (const a of all) { out.set(a, p); p += a.length; }
    return out;
  }

  // ---------- Styles ----------
  const BLUE = 'FF0033CC', RED = 'FFFF0000';
  const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="00"/></numFmts>
<fonts count="8">
<font><sz val="11"/><name val="Arial"/></font>
<font><b/><sz val="20"/><name val="Arial"/></font>
<font><b/><sz val="11"/><name val="Arial"/></font>
<font><b/><sz val="14"/><name val="Arial"/></font>
<font><b/><sz val="14"/><color rgb="${RED}"/><name val="Ink Free"/></font>
<font><b/><sz val="14"/><name val="Ink Free"/></font>
<font><b/><sz val="14"/><color rgb="${BLUE}"/><name val="Ink Free"/></font>
<font><b/><sz val="12"/><name val="Arial"/></font>
</fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color auto="1"/></left><right style="thin"><color auto="1"/></right><top style="thin"><color auto="1"/></top><bottom style="thin"><color auto="1"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="14">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" shrinkToFit="1"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="5" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="4" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="6" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="7" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
<xf numFmtId="3" fontId="4" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="164" fontId="4" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="3" fontId="6" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="164" fontId="6" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
  const S = { DEF: 0, TITLE: 1, DESC: 2, BOX: 3, HEAD: 4, INK: 5, INK_RED: 6, INK_BLUE: 7, SUB: 8, SHS_RED: 9, CTS_RED: 10, SHS_BLUE: 11, CTS_BLUE: 12 };

  const strCell = (ref, s, v) => `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
  const numCell = (ref, s, v) => `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
  const fCell = (ref, s, f, v) => `<c r="${ref}" s="${s}"><f>${f}</f><v>${v}</v></c>`;
  const blank = (ref, s) => `<c r="${ref}" s="${s}"/>`;
  const num = n => String(Math.round(n * 1e6) / 1e6);
  const fmtPrice = p => (Math.abs(p - Math.round(p)) < 1e-9 ? Math.round(p).toLocaleString('en-US') : p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

  const PAGE_ROWS = 48; // detail rows per section (was 35, +13); the row after them = closing balance (Bal B/F)

  /** value of a balance at a unit price -> whole shillings + cents (2 digits) */
  function split(bal, price) {
    const v = Math.round(((Number(bal) || 0) * (Number(price) || 0)) * 100) / 100;
    const shs = Math.trunc(v); const cts = Math.round((v - shs) * 100);
    return cts === 100 ? [shs + 1, 0] : [shs, Math.abs(cts)];
  }

  /**
   * opts: { good, itemNo, classNo, unit, depot, periodText, opening, openPrice,
   *         rows:[{date, kind:'R'|'I', qty, voucher, unitPrice}], pageRows }
   * Layout (repeated for every section of `pageRows` detail rows):
   *   rows 1-3: STORES LEDGER / DESCRIPTION / CLASS NO. UNIT OF ISSUE PRICE | ITEM NO. MAXIMUM MINIMUM
   *   rows 4-5: Date | Voucher No. | Received | Issued | Balance | Value (Shs. | Cts)
   *   Bal C/F (opening, red) -> detail rows -> Bal B/F (closing, red). Closing of a section = opening of the next.
   */
  function makeFiles(o) {
    const COLS = [16, 24, 20, 20, 26, 18, 8];
    const N = Math.max(1, Number(o.pageRows) || PAGE_ROWS);
    // 48 detail rows + 7 other rows must still print on ONE A4 page per section, so rows are a little lower when a section is long
    const RH = N > 35 ? 18 : 22, H1 = N > 35 ? 30 : 34, H2 = N > 35 ? 24 : 26, H4 = N > 35 ? 22 : 24, H5 = N > 35 ? 20 : 22;
    const rowsXml = [], merges = [], breaks = [];
    const row = (r, ht, cells) => rowsXml.push(`<row r="${r}" ht="${ht}" customHeight="1">${cells}</row>`);
    const all = o.rows || [];
    const chunks = [];
    for (let i = 0; i < all.length; i += N) chunks.push(all.slice(i, i + N));
    if (!chunks.length) chunks.push([]);

    let r = 0, bal = Number(o.opening) || 0, price = Number(o.openPrice) || 0, prevClosingRow = null;
    // value cells of a red balance row (opening / closing)
    const valCells = (rr, st1, st2, fromRow) => {
      const [shs, cts] = split(bal, price);
      if (fromRow != null) return fCell('F' + rr, st1, `F${fromRow}`, shs) + fCell('G' + rr, st2, `G${fromRow}`, cts);
      const f = `ROUND(E${rr}*${num(price)},2)`;
      return fCell('F' + rr, st1, `TRUNC(${f})`, shs) + fCell('G' + rr, st2, `ROUND((${f}-TRUNC(${f}))*100,0)`, cts);
    };
    chunks.forEach((chunk, ci) => {
      const t1 = r + 1, t2 = r + 2, t3 = r + 3, t4 = r + 4, t5 = r + 5;
      if (ci > 0) breaks.push(r);
      // price(s) shown in the PRICE box of this section (distinct, in order; opening price first)
      const seen = []; const add = p => { if (p > 0 && !seen.includes(p)) seen.push(p); };
      add(price); chunk.forEach(x => add(Number(x.unitPrice) || 0));
      const priceTxt = !seen.length ? '' : seen.length <= 3 ? seen.map(fmtPrice).join(' / ') : fmtPrice(seen[seen.length - 1]) + ' (varies)';
      // ----- title block (like the paper STORES LEDGER) -----
      row(t1, H1, strCell('A' + t1, S.TITLE, 'STORES LEDGER') + ['B', 'C', 'D'].map(c => blank(c + t1, S.TITLE)).join('') +
        strCell('E' + t1, S.BOX, 'CLASS NO.: ' + (o.classNo || '')) + strCell('F' + t1, S.BOX, 'ITEM NO.: ' + (o.itemNo || '')) + blank('G' + t1, S.BOX));
      row(t2, H2, strCell('A' + t2, S.DESC, 'DESCRIPTION:  ' + String(o.good || '').toUpperCase()) + ['B', 'C', 'D'].map(c => blank(c + t2, S.DESC)).join('') +
        strCell('E' + t2, S.BOX, 'UNIT OF ISSUE: ' + (o.unit || '')) + strCell('F' + t2, S.BOX, 'MAXIMUM:') + blank('G' + t2, S.BOX));
      row(t3, H2, strCell('A' + t3, S.SUB, [o.depot ? String(o.depot).toUpperCase() : '', o.periodText || ''].filter(Boolean).join('     ')) + ['B', 'C', 'D'].map(c => blank(c + t3, S.SUB)).join('') +
        strCell('E' + t3, S.BOX, 'PRICE: ' + priceTxt) + strCell('F' + t3, S.BOX, 'MINIMUM:') + blank('G' + t3, S.BOX));
      merges.push(`A${t1}:D${t1}`, `F${t1}:G${t1}`, `A${t2}:D${t2}`, `F${t2}:G${t2}`, `A${t3}:D${t3}`, `F${t3}:G${t3}`);
      // ----- column headings -----
      row(t4, H4, strCell('A' + t4, S.HEAD, 'Date') + strCell('B' + t4, S.HEAD, 'Voucher No.') + strCell('C' + t4, S.HEAD, 'Received') +
        strCell('D' + t4, S.HEAD, 'Issued') + strCell('E' + t4, S.HEAD, 'Balance') + strCell('F' + t4, S.HEAD, 'Value') + blank('G' + t4, S.HEAD));
      row(t5, H5, ['A', 'B', 'C', 'D', 'E'].map(c => blank(c + t5, S.HEAD)).join('') + strCell('F' + t5, S.HEAD, 'Shs.') + strCell('G' + t5, S.HEAD, 'Cts'));
      merges.push(...['A', 'B', 'C', 'D', 'E'].map(c => `${c}${t4}:${c}${t5}`), `F${t4}:G${t4}`);
      // ----- opening balance (Bal C/F): first = GIMIS opening, next = previous closing -----
      r = t5 + 1;
      row(r, RH, blank('A' + r, S.INK_RED) + strCell('B' + r, S.INK_RED, 'Bal C/F') + blank('C' + r, S.INK_RED) + blank('D' + r, S.INK_RED) +
        (prevClosingRow == null ? numCell('E' + r, S.INK_RED, num(bal)) + valCells(r, S.SHS_RED, S.CTS_RED) : fCell('E' + r, S.INK_RED, `E${prevClosingRow}`, num(bal)) + valCells(r, S.SHS_RED, S.CTS_RED, prevClosingRow)));
      // ----- details -----
      for (const x of chunk) {
        r++;
        const prev = r - 1, q = Number(x.qty) || 0;
        if (Number(x.unitPrice) > 0) price = Number(x.unitPrice);
        if (x.kind === 'S') {   // period summary (day / month / year): received and issued totals on one row
          const rc = Number(x.received) || 0, is = Number(x.issued) || 0, tok = String(x.voucher || '');
          const adds = Math.abs(bal + rc - is - x.balance) < 1e-6;   // normal case: keep the live formula
          bal = x.balance;
          row(r, RH, strCell('A' + r, S.INK_BLUE, x.date) + (tok ? strCell('B' + r, S.INK_BLUE, tok) : blank('B' + r, S.INK_BLUE)) +
            (rc ? numCell('C' + r, S.INK_RED, num(rc)) : blank('C' + r, S.INK)) + (is ? numCell('D' + r, S.INK_BLUE, num(is)) : blank('D' + r, S.INK)) +
            (adds ? fCell('E' + r, S.INK_BLUE, `E${prev}+C${r}-D${r}`, num(bal)) : numCell('E' + r, S.INK_BLUE, num(bal))) + valCells(r, S.SHS_BLUE, S.CTS_BLUE));
        } else if (x.kind === 'R') {
          bal += q;
          const rv = x.voucher == null ? '' : String(x.voucher).trim();   // RECEIVED row: receipt voucher no from GIMIS Inventory
          row(r, RH, strCell('A' + r, S.INK_RED, x.date) + (rv ? strCell('B' + r, S.INK_RED, rv) : blank('B' + r, S.INK_RED)) + numCell('C' + r, S.INK_RED, num(q)) + blank('D' + r, S.INK) +
            fCell('E' + r, S.INK_RED, `E${prev}+C${r}-D${r}`, num(bal)) + valCells(r, S.SHS_RED, S.CTS_RED));
        } else {
          bal -= q;
          const tok = x.voucher == null ? '' : String(x.voucher).trim();
          row(r, RH, strCell('A' + r, S.INK_BLUE, x.date) + (tok ? strCell('B' + r, S.INK_BLUE, tok) : blank('B' + r, S.INK_BLUE)) + blank('C' + r, S.INK) + numCell('D' + r, S.INK_BLUE, num(q)) +
            fCell('E' + r, S.INK_BLUE, `E${prev}+C${r}-D${r}`, num(bal)) + valCells(r, S.SHS_BLUE, S.CTS_BLUE));
        }
      }
      // ----- closing balance (Bal B/F) -----
      const lastDetail = r; r++;
      row(r, RH, blank('A' + r, S.INK_RED) + strCell('B' + r, S.INK_RED, 'Bal B/F') + blank('C' + r, S.INK_RED) + blank('D' + r, S.INK_RED) +
        fCell('E' + r, S.INK_RED, `E${lastDetail}`, num(bal)) + valCells(r, S.SHS_RED, S.CTS_RED, lastDetail));
      prevClosingRow = r;
    });
    const lastRow = r;

    const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<dimension ref="A1:G${lastRow}"/>
<sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews>
<sheetFormatPr defaultRowHeight="18"/>
<cols>${COLS.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${rowsXml.join('')}</sheetData>
<mergeCells count="${merges.length}">${merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>
<printOptions horizontalCentered="1"/>
<pageMargins left="0.4" right="0.4" top="0.3" bottom="0.45" header="0.15" footer="0.2"/>
<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/>
<headerFooter><oddFooter>&amp;CPage &amp;P of &amp;N</oddFooter></headerFooter>
${breaks.length ? `<rowBreaks count="${breaks.length}" manualBreakCount="${breaks.length}">${breaks.map(b => `<brk id="${b}" max="16383" man="1"/>`).join('')}</rowBreaks>` : ''}
</worksheet>`;

    const files = [
      ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
      ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets><sheet name="STORES LEDGER" sheetId="1" r:id="rId1"/></sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
      ['xl/styles.xml', STYLES],
      ['xl/worksheets/sheet1.xml', sheet],
    ].map(([name, text]) => ({ name, data: enc.encode(text) }));
    return files;
  }
  const build = o => zip(makeFiles(o));
  async function deflateRaw(data) {
    const cs = new CompressionStream('deflate-raw'), w = cs.writable.getWriter();
    w.write(data); w.close();
    return new Uint8Array(await new Response(cs.readable).arrayBuffer());
  }
  async function buildAsync(o) {
    const files = makeFiles(o);
    if (typeof CompressionStream === 'undefined') return zip(files);
    const out = [];
    for (const f of files) out.push({ name: f.name, data: await deflateRaw(f.data), raw: f.data });
    return zip(out);
  }

  root.LedgerXlsx = { build, buildAsync };
  if (typeof module !== 'undefined') module.exports = root.LedgerXlsx;
})(typeof window !== 'undefined' ? window : globalThis);
