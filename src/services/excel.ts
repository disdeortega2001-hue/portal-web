import ExcelJS from 'exceljs';
import type { Response } from 'express';
import { EMPRESA_RIF } from './helpers.ts';

export type FormatoColumnaExcel = 'texto' | 'entero' | 'usd' | 'bs' | 'fecha';

export interface ColumnaTablaExcel {
  header: string;
  formato?: FormatoColumnaExcel;
  totalsRowFunction?: 'sum' | 'count' | 'average' | 'min' | 'max' | 'none';
  totalsRowLabel?: string;
  width?: number;
}

export interface ConfigTablaExcel {
  nombre: string;
  titulo?: string;
  subtitulo?: string;
  filtros?: Array<[string, string]>;
  columnas: ColumnaTablaExcel[];
  filas: Array<Array<string | number | Date | null | undefined>>;
  mostrarTotales?: boolean;
  tablaNombre?: string;
}

const NUM_FMT: Record<FormatoColumnaExcel, string | undefined> = {
  texto: undefined,
  entero: '#,##0',
  usd: '"USD "#,##0.00',
  bs: '"Bs. "#,##0.00',
  fecha: 'dd/mm/yyyy hh:mm',
};

function sanitizeTableName(raw: string, index: number): string {
  const clean = raw.replace(/[^A-Za-z0-9_]/g, '_').replace(/^[^A-Za-z_]/, 'T_');
  return `${clean || 'Tabla'}_${index}`;
}

function calcWidth(col: ColumnaTablaExcel, colIdx: number, filas: Array<Array<unknown>>): number {
  if (col.width) return col.width;
  let maxLen = col.header.length + 4;
  for (const row of filas) {
    const val = row[colIdx];
    const text =
      val instanceof Date
        ? '00/00/0000 00:00'
        : typeof val === 'number'
          ? (col.formato === 'usd' ? `USD ${val.toFixed(2)}` : col.formato === 'bs' ? `Bs. ${val.toFixed(2)}` : String(val))
          : String(val ?? '');
    if (text.length > maxLen) maxLen = text.length;
  }
  return Math.min(46, Math.max(12, maxLen + 3));
}

export function crearLibroExcel(): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Inversiones Rialto 7 C.A.';
  wb.created = new Date();
  return wb;
}

export function agregarHojaTabla(wb: ExcelJS.Workbook, cfg: ConfigTablaExcel, idx = 1): ExcelJS.Worksheet {
  const sheetName = cfg.nombre.replace(/[\\/*?:[\]]/g, '').slice(0, 31) || `Hoja${idx}`;
  const ws = wb.addWorksheet(sheetName, {
    views: [{ showGridLines: true }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });

  let rowCursor = 1;
  const totalCols = Math.max(2, cfg.columnas.length);

  if (cfg.titulo) {
    const titleRow = ws.getRow(rowCursor);
    titleRow.getCell(1).value = `INVERSIONES RIALTO 7 C.A. — RIF ${EMPRESA_RIF}`;
    titleRow.getCell(1).font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF052B70' } };
    ws.mergeCells(rowCursor, 1, rowCursor, totalCols);
    rowCursor++;

    const subRow = ws.getRow(rowCursor);
    subRow.getCell(1).value = cfg.titulo;
    subRow.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FF0F1B2D' } };
    ws.mergeCells(rowCursor, 1, rowCursor, totalCols);
    rowCursor++;

    if (cfg.subtitulo) {
      const infoRow = ws.getRow(rowCursor);
      infoRow.getCell(1).value = cfg.subtitulo;
      infoRow.getCell(1).font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF475569' } };
      ws.mergeCells(rowCursor, 1, rowCursor, totalCols);
      rowCursor++;
    }

    if (cfg.filtros && cfg.filtros.length > 0) {
      for (const [k, v] of cfg.filtros) {
        const fRow = ws.getRow(rowCursor);
        fRow.getCell(1).value = k;
        fRow.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF334155' } };
        fRow.getCell(2).value = v;
        fRow.getCell(2).font = { name: 'Calibri', size: 10, color: { argb: 'FF0F1B2D' } };
        if (totalCols > 2) ws.mergeCells(rowCursor, 2, rowCursor, totalCols);
        rowCursor++;
      }
    }

    rowCursor++;
  }

  const filasPreparadas =
    cfg.filas.length > 0
      ? cfg.filas.map((r) =>
          cfg.columnas.map((_, cIdx) => {
            const val = r[cIdx];
            return val === undefined || val === null ? '' : val;
          })
        )
      : [cfg.columnas.map((_, cIdx) => (cIdx === 0 ? 'Sin registros para los criterios seleccionados' : ''))];

  const tieneTotales = Boolean(cfg.mostrarTotales && cfg.filas.length > 0);
  const startCell = `A${rowCursor}`;

  ws.addTable({
    name: sanitizeTableName(cfg.tablaNombre || sheetName, idx),
    ref: startCell,
    headerRow: true,
    totalsRow: tieneTotales,
    style: {
      theme: 'TableStyleMedium2',
      showRowStripes: true,
      showFirstColumn: false,
      showLastColumn: false,
    },
    columns: cfg.columnas.map((c, cIdx) => ({
      name: c.header,
      filterButton: true,
      ...(tieneTotales
        ? c.totalsRowLabel
          ? { totalsRowLabel: c.totalsRowLabel }
          : c.totalsRowFunction && c.totalsRowFunction !== 'none'
            ? { totalsRowFunction: c.totalsRowFunction }
            : cIdx === 0
              ? { totalsRowLabel: 'TOTAL' }
              : {}
        : {}),
    })),
    rows: filasPreparadas,
  });

  // Formateo de cabecera, filas, totales y anchos
  const headerRowObj = ws.getRow(rowCursor);
  headerRowObj.height = 24;
  headerRowObj.eachCell((cell) => {
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF052B70' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
  });

  const dataStart = rowCursor + 1;
  const dataEnd = rowCursor + filasPreparadas.length;
  for (let r = dataStart; r <= dataEnd; r++) {
    const rowObj = ws.getRow(r);
    rowObj.height = 20;
    cfg.columnas.forEach((col, cIdx) => {
      const cell = rowObj.getCell(cIdx + 1);
      const fmt = col.formato ? NUM_FMT[col.formato] : undefined;
      if (fmt) cell.numFmt = fmt;
      const isNumeric = col.formato === 'entero' || col.formato === 'usd' || col.formato === 'bs';
      cell.alignment = {
        vertical: 'middle',
        horizontal: isNumeric ? 'right' : 'left',
        wrapText: false,
      };
      cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F1B2D' } };
    });
  }

  if (tieneTotales) {
    const totRow = ws.getRow(dataEnd + 1);
    totRow.height = 22;
    cfg.columnas.forEach((col, cIdx) => {
      const cell = totRow.getCell(cIdx + 1);
      const fmt = col.formato ? NUM_FMT[col.formato] : undefined;
      if (fmt) cell.numFmt = fmt;
      const isNumeric = col.formato === 'entero' || col.formato === 'usd' || col.formato === 'bs';
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF052B70' } };
      cell.alignment = { vertical: 'middle', horizontal: isNumeric ? 'right' : 'left' };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    });
  }

  cfg.columnas.forEach((col, cIdx) => {
    ws.getColumn(cIdx + 1).width = calcWidth(col, cIdx, filasPreparadas);
  });

  return ws;
}

export async function enviarExcel(res: Response, filename: string, wb: ExcelJS.Workbook): Promise<void> {
  const buf = await wb.xlsx.writeBuffer();
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(Buffer.from(buf));
}
